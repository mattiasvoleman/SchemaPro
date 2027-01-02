# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The Next.js web app is the product: every role uses it, and all planning and administration happen only there. The Expo app (`mobile/`) is a companion for teachers', pupils' and guardians' daily jobs. It has one cross-platform look with no per-OS design language, and admin on mobile is deliberately left out: an administrator who signs in to the app gets the Krisläge view (start, watch and end an alarm) and nothing else of the administration.

## Users

**Primary: the schemaläggare at one school.** This is the Administratör of one Swedish grundskola: usually the schemaläggare, rektor or biträdande rektor. They plan the school year and run the school day:
- grunddata;
- the lokal timplan and timplansposter;
- tjänstefördelning;
- generating, reviewing and publishing the schedule;
- every morning: teacher absence, cover, cancellations, leave decisions and reports.

They work at a desktop, in two modes:
- long, careful planning sessions in spring and before summer;
- short, time-pressed sessions every school day, such as a teacher calling in sick at 07.45 with lessons to cover.

Design work optimises for this person first (decided 2026-10-11).

**Secondary users, daily:**
- **Lärare** have their own schedule and record attendance in the first minutes of each lesson, on the web or in the offline app, often on a shared tablet. They also have:
  - room booking;
  - *Min tjänst*, their workload, read-only;
  - their own vikariepass;
  - their own absence report, where the school allows it.
- **Vikarier in the pool** are teachers without a tjänst. They are suggested only within the availability they declared.
- **Vårdnadshavare** are mostly on a phone. Under *Mina barn* they have:
  - each child's published week;
  - a sick report that takes under a minute and needs no phone call;
  - leave applications the school decides, which a family can take back while one waits;
  - notices;
  - the *Undervisningstid* card.
- **Elever** are children in F–9 and see their own schedule and attendance. From the day in *Myndig från*, adult students report their own absence and apply for their own leave, on the web and in the app (saving the decision is on the web); their guardians do not reach their leave or their absence reports, and are told nothing of their absence: no notice of an unreported absence and nothing from the absence watch.
- **Anyone with a link or a code** can open *Schemavisaren*, the login-free published week for a class, teaching group, teacher, pupil or room, when the school has chosen so: the viewer is for signed-in staff only until it says otherwise, and each kind of schedule is off, a list, or Fritext-ID (shown only to the holder of the exact code, drawn and handed out by the school). A pupil's schedule is only ever behind a code, and a person with a protected identity is never shown. The school creates the code, and it typically reaches families on a phone.

**What the roles are, and what is not modelled yet:**
- Administratör is one role with five profiles: full administrator, rektor, schemaläggare, expedition and läsare. The profile decides which of six areas a person writes (planering, schemaläggning, publicering, drift, personal, integrationer) and whether they decide (who is administrator, HR-läs, tjänst %, dataskydd): `AdminProfile` in `prisma/schema.prisma` and `src/auth/admin-areas.ts`, held equal to the database's `app.admin_profile_writes()` by tests.
- A huvudman (a kommun or a friskola's owner) owns schools. Its kommunadministratör keeps its members, schools and SS12000 keys, and its planerare read every school it owns as läsare: nothing written, nothing decided, no HR-läs (DEPLOYMENT §14, route `/huvudman`).
- Not modelled: a huvudman's central planners who *write*. Planning several schools from one place is not built; every write is a school's own.

## Product Purpose

Rastra runs a Swedish school's whole planning chain and its school day in one place:
1. The **lokal timplan** in minutes per week, checked against the hours skolförordningen guarantees.
2. **Tjänstefördelning** in minutes against each teacher's riktmärke, with behörighet as data.
3. A **grundschema** that the engine computes to keep every hard rule.
4. **Publishing** with validity dates and a draft layer.
5. The **dated calendar**, where attendance, absence, cover and cancellations live.
6. **Rolling it all forward** into the next läsår every June.

What success means:
- A school can stop using Skola24 and run its whole year on Rastra.
- The schemaläggare trusts the generator, because every refusal names its cause.
- Teachers and families see the published truth without calling the school.

The owner's engineering thresholds (brief of 2026-08-05: LCP, bundle size, the engine's run time, API latency, coverage, WCAG) are measured in `docs/verification-baseline.md`. Several are not met, so no page may claim them.

## Positioning

**Stance:** Rastra replaces Skola24 end to end (decided 2026-10-11). It covers the full chain from timplan to the school day. It is not a scheduling engine that feeds someone else's platform, which was the July stance and is now retired.

**What a neighbouring product could not truthfully claim** (from vendor pages read 2026-10-05/06, see the Gap Analysis & Roadmap document):
- **The generator explains itself.** It never answers just "infeasible". It names the cause in the school's own words with the numbers involved, ends with a remedy, ranks causes and probes which rule to relax. The comparison rates this ahead of Skola24, Untis, aSc and Lectio.
- **The national timplan is data.** Skolförordningen bilaga 1–4 is versioned and scoped by cohort, the 2028 tioårig grundskola included. Teaching time is reconciled in three layers per pupil: planned against the timplan, scheduled against planned, delivered against scheduled. No leader ships the national table.
- **Tjänstefördelning works in minutes.** Behörighet is data, uppdrag count toward load, and the engine proposes a staffing. Skola24 stores no behörighet.
- **Vikarie planning never breaks a hard rule.** It has a cover board, ranked suggestions and *Fördela dagen*. Skola24 has no vikarie module.
- **Privacy is built in.** Row-level security covers every table. The engine sees only anonymous ids and minutes, never names. No personnummer is stored.

**Describe the engine by what it does, not as AI** (decided 2026-10-11). It is a constraint solver (OR-Tools CP-SAT), with no ML and no language model. Copy says what it does: it computes a schedule that keeps every rule, and says why when it can't. The plain name in running text is **motorn** in Swedish and **the engine** in English (decided 2026-12-12): the words the app already uses most (about 210 and 150 uses in `web/messages`), and the technical names stay as they are (`optimization-engine/`, `AI_ENGINE_URL`). "solvern" (7 uses in `web/messages/sv.json`) is jargon to a Swedish reader and is replaced by "motorn" (U10b); "AI-motorn" in the web copy may stand. The tagline is the brand's own choice and keeps "AI-driven" (see Brand Commitments).

## Operating Context

**The four phases of the year's work** (user manual §2.1):
1. **Kom igång**, once per läsår.
2. **Planering** — "här avgörs schemats kvalitet".
3. **Schemaläggning** — cheap to rerun and throw away.
4. **Daglig drift**.

The *grundschema* is the weekly template. The *kalender* holds dated lessons. Attendance, vikarier and inställda lektioner always belong to the calendar.

**The årscykel:**
- **Vårterminen:** *Rulla vidare*.
- **Försommar:** update grunddata, tjänster and uppdrag.
- **Before summer:** timplan and availability, then generate and review on the projected class lists.
- **After the last school day:** *Aktivera* the new year.
- **Before term starts:** save a version and publish.
- **15 October:** SCB's mätdatum for Pedagogisk personal, with submission due 2 November.
- **Terminsslut:** exports and the samverkansfil.

**Tjänstefördelning is negotiated in steps:** önskemål, preliminary, samverkan with the unions, then the schedule in June. Tjänstgöringsgrad is renegotiated every year.

**The daily rhythm:**
- A teacher reports sick in the morning and is entered in Lärarfrånvaro. Their lessons land on the Vikarietavla as *Behöver vikarie*.
- A guardian's sick report applies at once.
- Teachers mark attendance at the start of each lesson, sometimes offline.

**Documents the product produces or mirrors:**
- The huvudman's timplan decision, with a beslutsnotering and dnr.
- The printable *uppdragsbeskrivning* on Göteborgs Stad's template, with signature lines and a version.
- The samverkansfil.
- The SCB underlag (an underlag, not SCB's file).
- Payroll CSVs of vikarie hours.
- The A4 landscape week that hangs on the classroom door.
- The decision on a leave request, as a sheet to print or save as a PDF from the browser (*Spara beslutet*). The school does not print it for a pupil with a protected identity.

**Tenancy and time:** one school per tenant, in the Europe/Stockholm timezone. A login can belong to several schools (a teacher at two schools, a guardian with children at two): each school keeps its own row for the person, and the web switches school (`GET /api/v1/me/schools`, the `X-School-Id` header, DEPLOYMENT §12, user manual 2.3).

**Neighbouring systems:**
- SS12000 2.1: Rastra pulls the roster from IST or Edlevo through a reviewed diff, and provides the published schedule to systems such as Vklass.
- Hosting: Supabase (EU region recommended), with the API and engine on Railway and the web on Vercel.
- E-mail goes through Resend. Push goes through Expo and stays off until the school has a DPA covering it.

## Capabilities and Constraints

**Scope.** Rastra covers:
- grundskola F–9;
- anpassad grundskola, by ämnen and by ämnesområden;
- specialskola F–10;
- sameskola F–6;
- readiness for the 2028 tioårig grundskola.

Out of scope are gymnasium (there is no Course entity), förskola, fritids and grading.

**Shipped** (main at `a13cbd642`, 2026-12-16, read from `ccab75e36` of 2026-12-12 forward, commit by commit: the larger changes of the 62 commits since are in the lists below, and the repairs and the measurements are not; the first list was written at `bb47a2f` on 2026-10-11): lokal timplan with national checks and coverage, timplansposter with several lesson lengths, tjänstefördelning (Fas 1–5, staffing proposal included), year rollover, the CP-SAT timetable with named refusals, publishing (validity, draft, gates, bulk avbokning, Schemavisaren), the vikarie module, attendance with an offline queue, guardian absence and leave, notices by e-mail and push, SS12000 both ways, and Krisläge (an alarm for evacuation and lockdown, on the web as well as in the app).

Added since 2026-10-11:
- the school account for staff (Entra, Google), several schools per login, huvudman with its readers, and the five administrator profiles;
- Generera as a queue entry with one clock per request, Kontrollera veckan before a long run, the explanation of a timed-out run, changes that would let a refused week be laid, and a measuring stick of weeks shaped like real schools (nightly gate);
- the ordinance's teaching time (SFS 2026:1487, in force 2027-07-01) in tjänstefördelning, with the rektor's own level and exception;
- leave and absence: a family takes back a request that waits, a decided request is saved as a sheet or PDF from the browser's print (*Spara beslutet*), a leave mail names the school and one that asks about a request is not sent once it is decided, a pupil of age (*Myndig från*) applies for their own leave while their guardians no longer reach it, and a teacher's absence report can go to the administrators as a mail, never as push;
- readers for Skola24-shaped student, guardian and staff tables, saved column mappings, and the pseudonymiser (`/pseudonymisera`), where a school makes an example of its own file without names and with nothing leaving the browser;
- the pilot kit: *Vad kom in*, a safe reset of the demo school, *Provskolan* (`db:seed-provskola`, a school beside the demo school of the size the engine is measured on, 30 classes and 724 lessons a week to lay, with nothing on the board) and a trial plan for a person at the board (`docs/provplan-forsta-schemat.md`), the sakbeskrivning for a school's dataskyddsombud, a script that makes a school and its first administrator, a mass invitation that goes in parts, pupils and guardians without an e-mail address, the school's calendar (red days, lov proposals and the kommun's läsår times read in), an optimization profile that belongs to the school and not to a browser, a question asked once before a change in Direkt reaches families, and mail and push that wait in the database and survive a restart;
- manual editing of the grundschema, on a board of the week that the arrow keys move around in: a judge that names the rule a move breaks, *Möjliga tider* (where a lesson can stand), *Lägg ändå* (a lesson that stands against the ramtid or the lunch on purpose), a lock on every lesson moved by hand so that Generera lets it stand, and the *Marginal mellan lektioner* of the ramtider, which the board, the swaps and the förläggningar keep;
- laying the week from the board: *Att lägga* (a brick for each lesson the week lacks), *Lägg det som går* (one class, one year or the whole school, in batches that each have an *Ångra*; the teaching groups a subject has in one year, drawn from several classes, are laid at one time as one unit, DEPLOYMENT §35.13), *Ta in* (writes the proposal as one change, after a saved version) and *Fråga motorn* (puts the same question to the engine, which can prove that the rest cannot be laid). *Föreslå det som blev över* goes through what no round laid, and *Lås upp omgång* hands a round's lessons to the engine unlocked, so that the next Generera may move them, and *Får lektioner som redan ligger flyttas?* (*Får flytta*) lets a proposal move a lesson that already stands to make room for a brick, at most 30 in all, and never a locked one. *Lägg ett första schema* goes the whole of that way by itself, as a run in the background that says where it is, can be stopped, continued and undone, and lists what it left by class and reason, so that nobody presses a round at a time; a brick laid by *Gör plats* has an *Ångra*. *Skriv in förläggningarna* writes a school's förläggningar into the grundschema without the engine, and Generera can *Håll resten* or start from the year's schedule, last year's, a saved version or a schedule read from a file;
- what the hand does with what is left: each brick the proposal leaves, where some time is held by at most two lessons, says what stands in the way (the lesson, said by whether it holds the teacher, the room or the class), *Får flytta* goes as a chain of at most two unlocked lessons, each step judged and a refused second move undoing the first, and the dialog offers *Lås upp omgång* when what is left stands behind lessons the fill itself locked; a lesson that requires no room kind takes a room that no subject requires before a special room; *Vad kan ligga här* (a door on an empty time of the board) and *Möjliga tider* list the times with a free room first and say when only a shared room is free; *Gör plats* gives a brick without a room a free one, unless *Utan sal* is chosen; *I vägen* shows the whole chain, and a button in the list of proposals hands the locked lessons in the way to the engine, as *Lås upp* does, and asks the same time again (DEPLOYMENT §35.14, §35.18-§35.21);
- *Kontrollera veckan* and *Så gick tiden* say, for each tight year, the least number of minutes the week must shrink, or the ramtider grow, to leave the tight range, as at-least figures; *Kontrollera veckan* also names, by their requirements and never by an id, up to the twelve fullest teachers who stand at 85 % or more of the room their lessons can take in their fullest real week (and *Så gick tiden* says how many there are), and only beside a tight year (DEPLOYMENT §35.16); in Direkt nothing changes a published lesson before the school has answered the question, also when a run, *Håll resten*, *Skriv in det*, a schemaförslag or the room optimisation makes the change, and the room optimisation tells the families as a hand change does; the question before a restore says what the version breaks in the week it leaves; *Avbryt* under *Fråga motorn* releases the school's question and stops the search; and a write (*Ta in*, *Lås upp omgång*, *Flera på en gång*, a schedule read from a file, *Skriv in förläggningarna* or Generera) that waits more than five seconds for the year's lesson lock answers 409 SCHEDULE_BUSY and writes nothing;
- the pause of the fixed cleanings (§56) is told to the school: from Monday 2026-12-21 07:00 (the school's time) *rektor* and the full administrators of a school that has not decided get a message in the inbox that it begins on 2027-01-01, and from Monday 2027-01-04 07:00 that it has begun, once per person and phase (`FixedCleaningsNoticeJob`, DEPLOYMENT §59; mail and push are off, so the inbox is the channel; run against a database and not yet gone out on 2026-12-16); an address is one person's once in a school in whatever case it is written (§57), a text with a NUL character is refused with 400 and not 500 (§58), and a guardian whose custody has ended can no longer take back a request that waits;
- changing many lessons: *Byt plats*, *Gör plats*, *Annan ledig sal*, *Flera på en gång* (move, room, teacher, parking, lock and removal for a selection, with the answer before the write, and an *Ångra*), and a change from week N for a lesson, a block card or a selection;
- seeing and keeping the week: *Översikten* (a row for every class, teacher or room), the view beside the board with a lesson's class, teacher and room, an address that holds what the page shows, a saved version at every publication and a history with a way back to each step, and a refusal with a message when someone else changed the lesson first. The database itself holds a teacher, a room and a class once at a time: a double booking is refused at commit (DEPLOYMENT §53).

**Modules on main** (2026-12-12, the `gallring` line of 2026-12-14, the `board-fill`, `swaps`, `calendar` and `gallring` lines of 2026-12-16, the `first-schedule` line of 2026-12-25, the `teacher-handover` line of 2026-12-26, the `coming`, `today`, `search` and `guardian-attendance` lines of 2026-12-31, the `pupil-changes` and `school-menu` lines of 2027-01-01, the `call-home` line of 2027-01-02; one line each, the user manual's chapter in brackets: A for the administrator's manual, L for the teacher's and V for the guardian's). The gateway has 63 modules under `src/` (56 that are the product and 7 that are plumbing), beside the engine and the apps.

*Planning: grunddata, timplan and tjänst*
- `src/resources`: The school's grunddata: läsår, ämnen, salar, klasser, timplansposter, ramtider, raster, lunchsittningar, lov and availability, kept by the administrator; teachers set their own arbetstid. [A 3.1-3.4, 4.2, 4.4, 4.5, 5.1]
- `src/school-units`: The school's skolenheter and their årskurs span; units linked to the SS12000 source take name and code from it. Administrator. [A 3.4]
- `src/sites`: Skolområden and the minutes of travel between them: a lesson edit and a vikarie suggestion warn, and a teacher's load counts restid. Administrator. [A 2.5, 3.3]
- `src/timplan`: The lokal timplan in minutes per week, its decision, the check against skolförordningen and täckning; the Undervisningstid card for families. Administrator writes; teachers read. [A 4.1; V 7]
- `src/staffing`: Tjänstefördelning: each teacher's tjänst, behörighet, uppdrag and load in minutes against riktmärke, plus unstaffed posts. Administrator; teachers read their own Min tjänst. [A 4.3; L 3.2]
- `src/teacher-handover`: En ny lärare tar över: tries what a handover from a date would move to the successor, what clashes and what the two tjänster become, and carries it out as a job that can be stopped, continued and undone: posts, lessons, calendar passes, duties, supervision shifts, class teacher assignments and exam invigilation. Lists the posts that change teacher ahead (*Generera* and *Förslag* ask about them). Administrator with planering and schemaläggning. [A 4.3]
- `src/requirement-placements`: Förlagda poster: the administrator places a timplanspost's lessons, or a parallel block's, at fixed times before Generera, judged by the board's own clash rule. [A 4.2]
- `src/supervision`: Rastvaktsschema: rastvaktsområden and the passes of the year laid over the raster, showing breaks nobody watches and each teacher's passes. Administrator writes; teachers read. [A 4.6]
- `src/analysis`: Analys och planering: nyckeltal per teacher and school, cost basis per pupil and löneunderlag with konton; every administrator reads figures, payroll needs HR-läs. [A 6.21]
- `src/year-rollover`: Rulla vidare: carries a läsår, its tjänster and uppdrag into the next, then Aktivera moves the pupils on; next year's newcomers can be placed in their classes before that, and are shown their class and first day. Administrator, each June. [A 8, 8.1-8.3]

*Scheduling and the board*
- `src/optimization`: Generera: runs the engine for the grundschema as a queue entry, Kontrollera veckan, room and staffing proposals, Schemaförslag and the school's optimization profile. Administrator. [A 5.1, 5.2, 5.4, 5.9, 4.3]
- `src/calendar`: Editing the grundschema with a judge, Möjliga tider, Vad kan ligga här and many lessons at once; saved versions; cancel, vikarie and room on dated lessons. Administrator. [A 5.3, 5.5, 6.1]
- `src/board-tray`: Att lägga: a brick on the tray for each lesson the week lacks, and the write that lays one or locks many lessons. Administrator. [A 5.3]
- `src/board-fill`: Lägg det som går proposes where missing lessons fit, Ta in writes the proposal, Fråga motorn asks the engine the same question, and Föreslå det som blev över takes a chain of at most two moves and says what stands in the way. Administrator. [A 5.3]
- `src/first-schedule`: Lägg ett första schema: lays the year's missing lessons in the background by the board's own fill, as a run that can be stopped, continued and undone while the year holds what it left; the board has its button and panel. Administrator. [A 3.9, 5.3]
- `src/swaps`: Byt plats, Gör plats and Annan ledig sal: suggests and applies swaps and move chains, with the answer shown before the write, and names the locked lessons in the way, which the administrator can hand to the engine. Administrator. [A 5.3]
- `src/class-teacher`: Klasslärarens schema: a klasslärare edits their class's week inside the frame the schemaläggare sets, in a draft the schemaläggare or they publish. [A 6.19; L 3.6]
- `src/exams`: Provplanering: the school's exams and skrivsalar, with invigilators, laid by a planner that asks the engine; an exam is a schemabrytande aktivitet. Administrator. [A 6.5]

*Publishing and the calendar*
- `src/publication`: Publishing with validity, draft and gates; Avbokning; schemabrytande aktiviteter; printed weeks; and Schemavisaren for anyone with a link or code. Administrator. [A 5.6, 5.7, 5.8, 6.5, 7.1]
- `src/calendar-feed`: Kalenderprenumeration: a personal feed of the published week, for the calendar app of a teacher, pupil, guardian or administrator, opened by a secret address. [A 7.6; L 3.3; V 3.1]

*The school day: absence, cover and attendance*
- `src/today`: I dag on the administrator's start page: what waits, as counts with a link to each list. It reads the other modules and writes nothing. Administrator. [A 2.1]
- `src/search`: Sök: the active year's classes and teaching groups, the rooms and the people whose names match what the administrator types, at most twenty hits, each leading to the schema, the pupil's guardians or the row in Personer. It writes nothing but the läslogg. Administrator. [A 2.1]
- `src/cover`: Vikarieplanering: lärarfrånvaro, the Vikarietavla with ranked suggestions and Fördela dagen, Vikariefrågan to colleagues, the vikarie pool, hours and rastvakt cover. Administrator; teachers and vikarier. [A 6.2, 6.3, 6.4; L 7]
- `src/attendance`: Närvaro: a teacher records each lesson's attendance in its first minutes, also from the offline app; the administrator reads summaries. [A 6.6; L 4.1-4.3]
- `src/call-home`: Ring hem: a teacher is given the guardians' numbers for one pupil at a press, for their mentor class and the pupils on their lessons of the day; for a pupil of age, the pupil's own. [L 4.12]
- `src/school-day`: Skolans dag i ett svep: day and week of classes, teachers and rooms as grids, and who and what is free. Administrator and teachers. [A 6.15; L 3.5]
- `src/lesson-moves`: Elevens lektion för dagen: a teacher, mentor or administrator moves one pupil, for one date, from a lesson to a parallel one. [A 6.1]
- `src/lesson-log`: Lektionslogg: a teacher's topic and homework for a lesson, seen by its pupils and guardians, plus a substitute note; the klassbok prints a class's period. [A 6.11; L 3.4]
- `src/coming`: Kommande: tests, hand-ins and homework with a date, written by those who teach the group and seen ahead by pupils and guardians, with a warning when a week is full, and an optional daily summary (off by default) that tells pupils and guardians at 17:00 that something in the eight weeks ahead has changed. Teachers and administrators add and see them in the web; pupils and guardians read them on their start pages and in the app's Schema (a guardian nothing of a child of age). [A 6.11; L 3.4; V 3.2]
- `src/crisis`: Krisläge: an alarm for utrymning or inrymning with the teachers' uppropet, a live view and a protocol. Administrator starts; teachers mark pupils. [A 6.14; L 4.7; V 6.3]
- `src/room-bookings`: Lokalbokningar: a teacher books a room; a room that needs approval waits for the administrator's decision. [A 6.8; L 5]
- `src/local`: Lokal: bookable resources that are not rooms, associations that hire a room after school, and a utilisation report. Administrator; teachers book resources. [A 6.22; L 5.1]
- `src/meal-counts`: Måltidskollen: portions per lunch sitting for the kitchen, as a page and Excel file and a daily letter to the kitchen. Administrator. [A 6.18]
- `src/absence-watch`: Frånvarobevakning: limits the administrator sets for absence, counted nightly, with findings and a digest for mentor, rektor, kansli or guardian. [A 6.12; L 4.5; V 6.2]
- `src/absence-stats`: Frånvarostatistik över tid: absence month by month over three läsår per class and pupil, with patterns for a development talk. Administrator and mentor. [A 6.17; L 4.9]
- `src/reporting-rate`: Rapporteringsgrad: each teacher's share of held lessons with a saved register, with optional reminders. Administrator reads all; a teacher reads their own. [A 6.13; L 4.6]

*Families and pupils*
- `src/family`: Guardian links, the family's published week (Mina barn), sick reports, and leave requests that the school decides; guardian, pupil of age, mentor and administrator. [A 6.7, 6.23; L 4.4; V 3, 4, 5]
- `src/guardian-attendance`: Närvaro för vårdnadshavare: a school that turns it on shows a guardian the lessons of a child who is not of age, with what was marked and which have no mark. [A 6.13; V 3.3]
- `src/school-contact`: Skolans telefon och e-post: the number absence is reported to, the office's number and the school's address, filled in by the administration and read by everybody at the school. Administrator; teacher, pupil and guardian read. [A 6.15]
- `src/school-menu`: Matsedeln: what is served, one text per school and day, typed or pasted by the administration several days at a time under *Måltider* and shown beside the week to pupils, guardians and staff. Administrator; teacher, pupil and guardian read. [A 6.18; V 3]
- `src/ack`: Kvittens: a teacher or administrator asks a guardian to confirm a message, sees who confirmed and when, and one reminder goes out. [A 6.16; L 4.8; V 6.4]
- `src/checklists`: Checklistor: instruction proofs (which pupils have been instructed) and consent lists, with the consent asked of guardians through Kvittens. Teacher and administrator. [A 6.20; L 4.10, 4.11]
- `src/notifications`: Notiser: each person's inbox, e-mail and push preferences, device registration, and delivery of mail and push that survives a restart. All roles. [A 6.10; L 6; V 6, 6.1]

*People and access*
- `src/users`: The school's people: invitations, administrator profiles and role changes, pupils in bulk, skyddad identitet, and the list of schools a login belongs to. Administrator. [A 3.5, 2.2, 2.3]
- `src/pupil-changes`: A pupil's class change or last school day from a date: *Kommande ändringar* on the person, where it can be removed or made at once, and the job that makes it on the day; a change the school's rules refuse stays with its reason. Administrator. [A 3.5]
- `src/sign-in`: Logga in med skolkonto: the administrator chooses Microsoft or Google sign-in per e-mail domain and may require it for staff; the operator turns it on. [A 7.5]
- `src/huvudman`: Huvudman: a kommun or friskola owner keeps its members, its schools and its SS12000 keys; its members read the owned schools as läsare. Kommunadministratör. [A 2.4, 7.4]
- `src/sharing`: Delade lokaler och lärare: the minutes between schools of one huvudman, teachers two schools share, and salslån between the schools. Administrator. [A 2.5]
- `src/access-log`: Läslogg: shows the administrator who has read a person's information, when and through which channel (web, app, integration, calendar). [A 7.4]
- `src/gallring`: Gallring: the school's retention decisions, with a preview, and the nightly job that applies them and pseudonymises a departed person. It also holds the school's decision on the three fixed cleanings that touch records about people; from 2027-01-01 they are paused for every school that has not decided (DEPLOYMENT §56), and a job tells rektor and the full administrators of such a school before and after (DEPLOYMENT §59). Administrator. [A 7.4]
- `src/school-export`: Hela skolans data: rektor or a full administrator orders a file of everything, kept three days, and Registerutdrag for one person. [A 7.4]

*Data in and out*
- `src/import`: CSV import of teachers, pupils, guardians, groups, subjects, rooms, behörighet, uppdrag, timplan and timplansposter. Administrator. [A 3.6, 3.8]
- `src/import-templates`: Kolumnmappning: a school's saved column mappings for its import files, so differently named columns are read the same way each time. Administrator. [A 3.6]
- `src/intake`: Vad kom in: a read-only count of what the school's grunddata holds and what is missing before Generera; the pupils of the two gaps about single pupils are named on request, and that read is recorded. Administrator. [A 3.7]
- `src/schedule-exchange`: Schema som fil: exports the grundschema as a table, Untis or aSc file, and imports one after a preview, even as a saved version. Administrator. [A 7.7, 3.8]
- `src/integration`: SS12000 both ways: pulls the roster through a reviewed diff, serves data to systems with an API key, and records rektor's attendance-sharing decision. Administrator. [A 7.2, 7.3]

*Operation (plumbing)*
- `src/auth`: Plumbing: verifies the sign-in token and decides which role and administrator profile may call each route.
- `src/config`: Plumbing: validates the environment at startup and exposes typed settings to every module.
- `src/database`: Plumbing: the shared database service and connection pool that every module reads and writes through.
- `src/health`: Plumbing: liveness and readiness probes (/health, /health/ready) without sign-in, for the operator's hosting.
- `src/jobs`: Plumbing: the job runner that the nightly and periodic jobs of other modules register with, and the count readiness reports.
- `src/openapi`: Plumbing: serves the OpenAPI description of /api/v1 to administrators, for the school's IT department; no web page calls it. [A 7.3]
- `src/realtime`: Plumbing: Socket.IO live updates for staff, so the board, the Vikarietavla and Krisläge refresh and show who is editing.

*The other two parts of the product*
- `optimization-engine/`: The engine (motorn): a FastAPI service on OR-Tools CP-SAT that lays the grundschema, rooms, staffing and exams, checks a week and names refusal causes. [A 5.1, 5.2]
- `mobile/`: Expo apps: staff and pupils (schedule, offline attendance, a pupil's own attendance, vikarie requests, Krisläge) and guardians (Mina barn week, sick report, leave, Kvittens); only Krisläge for administrators. [L 4; V 8]

Three directories under `src/` have no module of their own: `common` (shared rules and readers that many modules import), `demo-school` (when the demo school may be deleted and made again) and `operator` (helpers for the script that makes a school and its first administrator).

**Constraints that shape design today:**
- Sign-in is by e-mail and password, and for staff a school account (Microsoft Entra ID or Google Workspace) that a school can choose and then require. The school account is built and off until the operator takes the setup steps (DEPLOYMENT §11); guardians and pupils sign in with a password. SSO through Skolfederation, BankID and Freja is not built yet, and municipal procurement expects it.
- The generator models parallel blocks (a språkval can be a block, which lays its posts at the same times), A/B weeks (a post can go odd or even weeks, and the two are planned separately), a teacher's daily cap and days, and *Sprid ämnen över veckan* as a weight (the user manual, chapters 3–5). What it does not do is lay the week of a school of a certain form within its budget: a högstadium with most subjects in groups across the classes, half groups, teachers on long chains of parallel groups and subjects that run one term only gets a TIMEOUT where a school whose subjects are taught class by class gets one within about half a minute (DEPLOYMENT §35, user manual 5.2). A refused or timed-out week says why and offers changes; it does not lay itself. What a school can do then is lay it on the board: *Lägg det som går* reached 84 to 95 % of the lessons of a measured whole-school week of that form (a ceiling, measured without the judge), what it left the engine proved impossible with the rest standing, and no measured road lays the week whole (DEPLOYMENT §35.11).
- The app is in Swedish and English only.
- The mobile apps, Rastra for staff and pupils and Rastra vårdnadshavare for guardians, have no administration beyond Krisläge: an administrator who signs in to Rastra starts, watches and ends an alarm, and one who teaches also gets the roll call (`mobile/src/screens/crisis/`, DEPLOYMENT §25). They have not been distributed: the build profiles and the runbook exist (`mobile/eas.json`, `docs/DEPLOYMENT.md` §15), but there is no EAS project yet, no build of them has reached a tester, and push has never reached a real device.

**Terms.** Keep the Swedish domain words in Swedish copy, without glossing:
- **Timplan** is the school's lokal timplan in minutes per week per subject and årskurs, a huvudman decision.
- **Timplansposter** is the requirements matrix (route `/admin/requirements`). It was renamed from "Timplan" on 2026-10-06.
- **Tjänstefördelning, tjänst, nedsättning, riktmärke, mål, saldo:** who teaches how many minutes, against which target.
- **Behörighet:** legitimation, behörig or tillåten, per subject and grade span.
- **Uppdrag:** mentorskap, rastvakt and the like.
- **Grundschema** is the weekly template; **kalender** holds the dated lessons.
- **Ramtider, raster, lunchsittningar, lov & studiedagar** describe the school day.
- **Avbokning** is a bulk cancellation that stays visible.
- **Vikarietavla** is the cover board.
- **Rulla vidare** and **Aktivera** are the steps of the year rollover.
- **Schemavisaren** is the public viewer.
- **Undervisningstid** is the per-pupil teaching time card.
- **Brädet** is the grundschema as a board of the week. **Att lägga** holds a **bricka** for each lesson the week lacks, **Lägg det som går** lays them as a proposal, **Lägg ett första schema** lays the whole week by itself in the background, and **Ta in** writes a proposal into the schedule.

English labels exist for all of them. A test enforces "Curriculum entries" as the English label for Timplansposter.

**Undecided** (do not invent answers):
- who English is for;
- buyer and business model: friskola or kommun, pricing. Multi-school support is built without waiting for a kommun buyer (decided 2026-10-11);
- whether to keep the name *Schemavisaren*, which is also the name of Skola24's viewer;
- the home domain (e-mail is sent as `noreply@schemapro.app`);
- whether biometric-only attendance submission in the app is intended.

## Brand Commitments

**Name.** The product is **Rastra** (decided 2026-10-17; formerly SchemaPro). The web app and every other application but the mobile apps (Schemavisaren, the guardian and pupil web, the admin) is **Rastra Schema** in Swedish, with the genitive *Rastra Schemas*, and **Rastra timetable** in English, the international name. The mobile apps are **Rastra** for staff and pupils and **Rastra vårdnadshavare** for guardians. The repository, packages, code identifiers, database, environment variables, API paths, storage keys and the hosting projects keep the old name, and so does everything a stored id or an integration derives from: the `X-SchemaPro-*` webhook headers, the ICS UIDs and the SS12000 id namespace. No logo, wordmark or favicon exists. The apps' icon, their splash and the tile on their sign-in screen reuse the web's brand tile, lucide's stock CalendarRange glyph in white on #5048e5 (`mobile/scripts/render-brand-assets.mjs`). Like the stock calendar icon on the web they are drawn from, they are placeholders, not a designed mark.

**Voice.** Swedish first, in the du-form: plain, declarative and procedural. The copy:
- explains why a rule exists;
- names a cause with its numbers and ends with a remedy ("Lägg till platser, vidga lunchfönstret, eller korta lunchen.");
- says what did *not* change when something fails;
- is honest about limits ("en mätning, inte ett bevis").

The manuals are ordered by workflow, not by feature, and end steps with *Kontrollera*.

**Wording rules:**
- A timplan shortfall is *under mål*, never *fel*. It is a warning, never a refusal, because the law allows anpassad studiegång and prioriterad timplan.
- A teacher is never named in engine messages, push, the public viewer, notices to substitutes, or family views of a cancelled or covered lesson.
- An absence reason is a category from a fixed list. Only the teacher and school leadership ever see it.
- Push text names no person, subject, group or room, because it shows on a locked screen.
- The engine is not called AI in running text. The exceptions are the tagline and the web's "AI-motorn" (the next two rules).
- The engine is called **motorn** in Swedish running text and *the engine* in English, and not "solvern" (decided 2026-12-12); the web's "AI-motorn" may stand.
- The tagline is **AI-driven schemaläggning & närvaro** (decided 2026-12-12, the brand's choice: solving the schedule with constraints and optimisation is AI in the classical sense, so the claim is not untrue), and it is not changed in a clean-up. Each mobile app keeps its own line: "Schema och närvaro för personal och elever" for Rastra, "Frånvaro, ledighet och schema för dina barn" for Rastra vårdnadshavare.

## Evidence on Hand

**Real content and proof:**
- **Three Swedish manuals** (HTML source and built PDFs):
  - `docs/manual/anvandarmanual.html` (utgåva 1.1, for rektor and schemaläggare);
  - `docs/manual/lararmanual.html` (1.1);
  - `docs/manual/vardnadshavarmanual.html` (1.2);
  - the PDFs, `docs/Rastra-Schema-*.pdf`.

  They contain no screenshots or images, and no English version exists.
- **Competitive research** with dated sources: the Gap Analysis & Roadmap document of 2026-10-05/06.
- **The measured baseline,** `docs/verification-baseline.md`. Seven of fifteen rows pass, seven fail against a measured number and one is not measured (2026-12-12). The engine is validated at 1,300 pupils (about 9.5 min) and times out at 2,000, against a target of 2,000 in under 10 s; for weeks shaped like a real school's, the line between a week it lays and one it does not is measured in DEPLOYMENT §35.
- **The security audit,** `docs/SECURITY_AUDIT.md` (2026-07-11): 11 findings, all recorded as fixed. It has not been done again, and says so.
- **A sakbeskrivning for a school's dataskyddsombud,** `docs/dataskydd-sakbeskrivning.md` (2026-11-23, read again on 2026-12-12 against the law text and the pause of the fixed cleanings, and on 2026-12-16 for the address key, the letter of the notice and the notice of the pause only: the 46 commits since `17d840fa1` are otherwise not read against it): what the system does with personal data, belagt in the code. It says itself that it is not an avtalsmall, a registerförteckning or a legal assessment, and it lists what only the owner can answer (its section 13).
- **Public reference data:** skolförordningen bilaga 1–4 (grundskola 6 890 h; 7 424 h from HT 2028), seeded in `prisma/migrations/20261006090000_den_nationella_timplanen_ar_referensdata`.

**Demo data, not evidence:** "Demo Skola" in `prisma/demo-school.ts` (run by `prisma/seed.ts`), with fictional teachers and 80 fictional pupils.

**Absent, and must never be fabricated:**
- customers or pilot schools (none as of 2026-10-11);
- testimonials, case studies, quotes or press;
- usage figures;
- pricing;
- certifications;
- an SLA, a DPA template or a registerförteckning (the sakbeskrivning above is none of the three);
- a store listing for the app;
- any claim that the brief's numeric targets are met.

## Product Principles

1. **Earn the schemaläggare's trust.** Every refusal names its cause in the school's words, with numbers and a way out. Nothing fails silently, and an empty view says why it is empty.
2. **Warn where the law allows deviation; refuse only where a rule is hard.** Checks default to *Varna*. A shortfall reads *under mål*.
3. **Show each person exactly what their role needs, and no more.** No names to the engine, no reasons to colleagues or families, no personnummer stored.
4. **Follow the Swedish school year and its documents** (timplan decision, tjänstefördelning, samverkan, SCB, the June rollover) rather than generic scheduling abstractions.
5. **One chain, one truth.** Planning, the published schedule and the school day share their data. Families see what was published, and what was delivered is what gets counted.
6. **Each school sets its own rules.** Policies differ between schools, so they are school settings, never product defaults. Examples are who may decide leave (rektor delegates to teachers), a teacher's daily teaching cap (set by the administrator) and Varna or Vägra (decided 2026-10-11).

## Accessibility & Inclusion

**Commitment:** WCAG 2.1 AA on every screen (decided 2026-10-11). That includes the signed-in admin, teacher, pupil and guardian screens, the public viewer and the mobile app, not just login. Kommunal buyers typically ask for EN 301 549, which builds on WCAG 2.1 AA.

**Today's coverage is narrower than the commitment:**
- axe runs on every signed-in page, for every role, in light and dark and at desktop and phone width (290 tests in CI's `a11y` project on 2026-11-25: `web/e2e/a11y-app.spec.ts` for the signed-in pages, `a11y.spec.ts` for the public pages and the keyboard checks, and `aria.spec.ts` for the accessibility trees), and the accessibility tree of the main screens is compared with saved versions (`web/e2e/aria-baselines/`). Lighthouse runs nightly on the public auth pages. No manual keyboard or screen-reader pass with a person has been done: the script is `docs/skarmlasartest.md`, and the accessibility statement says it remains.
- Reduced motion is honoured on the web (`@media (prefers-reduced-motion: reduce)`, `web/app/globals.css`). The app is not checked for it.
- The web's mobile nav drawer closes on Escape and keeps Tab inside it (`web/components/layout/app-shell.tsx`).
- The app is not scanned automatically, it uses accessibility props sparingly, and guardians type dates as text.

**Who the users are:**
- children from förskoleklass to åk 9;
- guardians on phones, with times shown in the school's timezone wherever the reader is;
- teachers acting in the first minutes of a lesson;
- schemaläggare working in dense matrices for hours.

The app is in Swedish and English only. Skola24 offers guardians six languages.
