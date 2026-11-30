# Timetable planning & editing

Implemented feature set (Tiers 1–3 of the flexibility roadmap).

## Editing (admin → Master timetable)

- **Drag & drop** — drag a lesson to move it (5-min snap), drag its bottom edge to resize. The ghost turns green/red live based on the client conflict engine; invalid drops are never saved.
- **Smart suggestions** — dropping on an occupied slot opens the nearest conflict-free slots, ranked by distance; click one to apply. A time is offered only if the page's own check lets it through **and** the gateway's possible-times answer calls it free (`startsTheGatewayLets`, `web/lib/possible-times.ts`): the page holds no room lent to another school, nor a teacher's lessons there (OTHER_SCHOOL), and the answer the board holds for a dragged lesson is read, else asked, and where it does not come in time (2.5 s) or comes in another shape the page's check alone decides, as before.
- **A stretch painted "Ledigt, annan sal" is laid with the mouse too** — while a lesson is dragged the board paints where it can stand; over a square of a stretch that is free only in another room the ghost turns valid and carries that room (`PossibleHold` follows the ghost and the answer, `web/components/schedule/possible-layer.tsx`), and the drop moves the lesson there with `roomId`, as Enter does. Only a move of the lesson's own length: a resize is not a start the gateway judged.
- **Click empty slot / "Add lesson"** — manually create lessons (`POST /api/v1/master-lessons`); delete and duplicate from the lesson editor (`DELETE /api/v1/master-lessons/:id`).
- **Locking** — lock toggle per lesson (manual creates default to locked). Locked lessons survive regeneration: the gateway subtracts them from the requirement demand and sends them to the solver as `fixedLessons` (hard blockers by teacher/group/room). Regeneration now deletes **unlocked lessons only**.
- **Undo/redo** — Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z (or Ctrl+Y) plus toolbar buttons; every step replays through the gateway so validation and audit still apply. An undo pressed before a change has been answered waits for it and takes back that one (*Ett Ångra före svaret* below).
- **Bulk editing** — shift-click lessons to multi-select, then Lock / Unlock / Delete from the bulk bar (single undo step).
- **Conflict surfacing** — existing clashes (teacher/room/group double-bookings, weekly UNAVAILABLE constraints) are highlighted with a red ring and counted in a banner; detection in `web/lib/conflicts.ts` mirrors server validation.
- **Views** — combined grid plus "By teacher / By room / By class" lane views; all lanes stay fully editable.
- **Versions** — save named snapshots, rename them, compare one with the grid or with another version, restore any snapshot after being asked (an automatic safety snapshot is taken first). `api/v1/schedule-versions`. See *Versionerna (E9)* below.
- **Audit trail** — every create/update/delete/regenerate/restore is appended to `ScheduleChangeLogs` (before/after JSON, actor).

## One judge for a hand edit (En domare med ord, E1)

A lesson of the grundschema is held to the same rules whichever road it is written by: the PATCH and the create, a block's
card, a swap's apply and a förläggning. `src/calendar/lesson-judge.ts` is the hand edit's: the clash rule
(`findConflicts`: teacher, room, class, shared pupils, weekly closures), the stage's ramtid, the class's meal, the weekly rules
on whole årskurser, and the other schools' holds on a shared teacher or a room (`FRAME`, `LUNCH`, `GRADE_RULE` and
`OTHER_SCHOOL`, the board's rules of `src/swaps/board-rules.ts`), and the school day: a lesson is not put on a Saturday or
a Sunday (`SCHOOL_DAY`, the förläggning's own first question, in its words).

- **A no has a code and the other lesson.** 409 `MASTER_LESSON_REFUSED`, with flat `params`: `reason` (the heaviest),
  `reasons` (all, comma-joined), and the reason's own figures: the other lesson's `className`, `subjectName`, `day`, `start` and
  `end` for a clash (never a person), `resource` for a weekly closure, `schools` for another school's hold, `requirement` for the
  member of a block's card it is about. `detail` is a Swedish sentence for the clients that read nothing else. No write path of
  the grundschema's lessons answers 409 without a code (`lesson-write-refusals.inventory.spec.ts`).
- **Låt stå.** A lesson that already stands against a frame, a meal, a rule on årskurser, another school's hold or the school
  day may be changed on anything but where it stands: the board's rules are asked of an edit that moves its day, clock, dated
  window or classes (a change of weeks from every week to odd ones moves none of them), another school's holds of what the edit
  CHANGES (a teacher or room it did not already have: a lesson whose teacher is held elsewhere may be given another room), the
  school day of an edit that changes the day, as a förläggning that has stopped holding may be saved beside its rows. The clash
  rule is not eased.
- **The läsande frågan.** `POST /api/v1/master-lessons/judge` asks one or more tänkta drag, judged together as one move, with the
  PATCH's verdict on the rules above and nothing written: `{ ok, moves: [{ lessonId, ok, placed?, refusals: [{ reason, params, text }] }] }`.
  It does not answer for the whole PATCH: the staffing policy's REFUSE (a teacher without behörighet in the subject) is asked
  only when the edit is saved, after the judge, and answers 409 with its own code (`STAFF_TEACHER_NOT_QUALIFIED`); the
  question says ok where the save then says that.
- **Held in place by** `scripts/test/probe-domaren.ts` (the same drag through the hand edit's, a swap's and a förläggning's judge
  over real Postgres, with the cases in `src/calendar/__fixtures__/lesson-judge-cases.json` that the web's mirror is held to) and
  `src/calendar/lesson-judge.property.spec.ts` (the other schools' holds and the board's rules over random facts).
  The file's first eighteen worlds have a class with no pupil in it, one class to a lesson, no window of dates and no other school;
  the worlds from the nineteenth on (`generateRichWorlds`, their cases after the first eighteen's) carry pupils with a home class,
  teaching groups of pupils from several classes (PUPILS), lessons with an extra class or with pupils named on them, lessons and
  meals that run in a window of dates, and a room that a second school has borrowed for an hour (OTHER_SCHOOL). The förläggning's
  judge is not asked to agree on a lesson that has an extra class or a named pupil: its row is a post's and has no word for them.
  The board's painting (`probe-mojliga-tider.ts`) is held to the same file, so a time the board paints open or closed is the time
  the judge lets through or refuses in every one of its worlds. After those come four richer worlds with no pupil named on a lesson
  (the possible-times probe holds its prune exact only where none is, since it cannot see one) and six edge worlds
  (`generateEdgeWorlds`), written by hand, that ask each turn of a comparison on both sides: a pupil named on two lessons, two windows
  of dates that meet on one day, a window that touches a meal's first or last day, an extra class of the younger stage's ramtid, a
  teaching group no pupil of which the ramtid reaches, and an hour lent to another school that a lesson touches without covering; a seventh asks for pupils who have left (`Users.isActive` false, `inactive` in the world): the
  judge reads active pupils only, so two groups, or a group and a class, that share only such a pupil share none, and a ramtid is read from the pupils who are there. The page reads the
  gateway's memberships the same way (`activeMemberships`, `use-schedule-engine.ts`).

## Att lägga: grundschemats bricklåda (E4)

`GET /api/v1/board-tray?academicYearId=…[&groupId=…]` (`src/board-tray/`) svarar med en **bricka** för varje lektion en timplanspost har kvar, räknad som Generera räknar:
samma funktion (`demandLeftOf`, `post-demand.ts`) genom samma läsning som Förlägg i veckan ritar sina poster med (`boardPostOf`), så att talet på brädet och talet Generera
skickar är ett. En skillnad, och den är brädets: det som redan står på grundschemat svarar en lektion, också det Generera lagt och ingen låst (Generera raderar det fria före
sin räkning, brädet visar det stående). En förläggning svarar en lektion och sägs för sig, en parkerad lektion svarar ingen, och en post i ett parallellt block läggs med
blocket (`blockId`, `cannotPlace: 'BLOCK'`). Ingen person nämns, bara id.

Svaret har `bricks` (den valda klassens, eller årets; längsta lektionerna först i fast ordning, `possibleTimes: null` tills E3:s fråga finns), huvudets tal (`tally`:
lektioner, lagda, svarade av en förläggning, kvar) och `groups` (kvar per klass, för klassväljaren). En läsning varje administratör får göra.

Hålls av `scripts/test/probe-att-lagga.ts` (mot riktig Postgres: samma tal som Förlägg i veckan, fria och parkerade lektioner, en förläggning, en annan skolas år) och, för hand mot
en riktig motor, `scripts/test/probe-att-lagga-motor.ts`: brickorna per post är det motorn sedan lägger, och facket är tomt efteråt.

### Att lägga en bricka (E4, läggningen)

`POST /api/v1/board-tray/lay` lägger en bricka på en tid. Brickan har en **bild** (`partKey`: hash av postens del — lärare, minuter, antal, låsta, lagda, kvar och id:na på de parkerade lektioner som är delens brickor; en lektion som flyttas i tid ändrar den inte), som läsningen
ger och som skrivningen jämför med det den ser med låset taget. Två som läst samma bild och lägger varsin: den första skriver, den andra får `409 REQUIREMENT_PLACEMENTS_STALE` (samma kod som
Förlägg i veckan) och ingenting skrivs för den. Läggningen tar årets lås (`enterGrundschemaWrite`, `lockYearForGrundschemaEdit`) och sedan postens (`lockPostForShares`) före läsningen, i samma
ordning som alla andra skrivningar på grundschemat, och skriver sedan med `createIn`/`updateIn` i samma transaktion, så att domaren (`judgeLessons`) dömer lektionen som varje handläggning och
ingenting läggs vid sidan av den.

- En vanlig bricka blir en ny **låst** lektion (`isLocked: true`, `isGenerated: false`): Generera låter den stå och räknar den som lagd (`PRESERVED_FROM_REGENERATION`), så att ingenting läggs två gånger.
- En **parkerad** lektion är en bricka, nämligen sig själv (`lessonId`), om den är postens egen (samma klass, ämne, lärare och längd) och, tillbakalagd, svarar posten (veckorna och datumen omsluter postens, som `lockCoversDemand` läser en stående lektion). Läggningen flyttar tillbaka den (`updateIn`, `isParked: false`), ingen ny lektion görs och den räknas inte två gånger. En läggning som inte nämner lektionen när delens alla brickor är parkerade lektioner nekas som en gammal bild (`409 REQUIREMENT_PLACEMENTS_STALE`): en ny lektion bredvid den parkerade vore en lektion för mycket.
- En lektion Generera skrivit från en förläggning (`fromPlacement`) vars rad tagits bort står kvar och räknas som lagd; läsningen matchar den mot postens tider i stället för mot raden.
- Utan sal läggs brickan som den är och svaret säger `noRoom: true` (Klart e: "Utan sal"). Salen väljer den som lägger, ur E3:s `room-choices` (rang 1 är den generatorn skulle ta). Läggningen frågar generatorns egen regel för salen (`roomAllowed`: platser, typ, årskurser, och skolans LOCK-regler för salar, nedan) och nekar en sal den inte skulle ta med `409 BOARD_ROOM_NOT_ALLOWED` och skälet i `params.reason` (`SEATS`, `TYPE`, `YEARS` eller `LOCK`: ämnets LOCK-regel för klassens årskurser nämner andra salar än den); domaren vägrar dessutom en sal som är upptagen eller stängd, som vid varje handredigering.
- Undantag med flit (`exempt: ['FRAME', 'LUNCH']`) bärs som vid en handredigering ("Lägg ändå"): domaren dömer det, och bara de två reglerna kan nämnas.
- **Direkt frågar först** (P5, beslut 8; granskaren g490, M-5). En parkerad lektion behåller sina kalenderrader, så att lägga tillbaka den flyttar publicerade lektioner som ett drag gör, och i läget Direkt i en publicerad period som skolan inte svarat om nekas läggningen med `409 DIRECT_REACH_UNANSWERED` och ingenting skrivs (lektionen ligger kvar på bricklådan, raderna är där de var, ingen notis har gått). Frågan ställs av skrivningen läggningen görs med: `updateIn` är PATCHens `update`, som frågar efter att kalendern följt med. En ny lektion (`createIn`) har inga kalenderrader förrän kalendern nästa gång genereras och når ingen. Hålls av `scripts/test/probe-direkt-fragan.ts` (i).
- Ett block läggs inte här, och inte heller en bricka utan lärare (`cannotPlace` → `409 BOARD_BRICK_CANNOT_BE_LAID`, med skälet i `params.reason`); en bricka som inte finns kvar efter låset är samma `409 REQUIREMENT_PLACEMENTS_STALE` som en gammal bild.

Hålls av `src/board-tray/board-tray.lay.spec.ts` och `board-tray.identity.spec.ts` (bild, parkerad, föräldralös, tvåa), samt `scripts/test/probe-att-lagga.ts` (al-e…al-g: mot riktig Postgres, två som lägger
samtidigt och en parkerad lektion som läggs tillbaka) och `scripts/test/probe-att-lagga-skrivvagen.ts` (sk-a…sk-f: domaren dömer läggningen som en handredigering, salen, parkerade lektioner, sex samtidiga).

## Possible times (Möjliga tider, E3)

`POST /api/v1/master-lessons/possible-times` answers "where can this lesson stand, and which time is best?" without writing anything. It
is the scheduler's door, as the judge is, and it names one subject: `lessonId` (a lesson that exists; a lesson on the tray is a brick) or
`brick` (a lesson that does not exist yet: group, subject, minutes, and what is known of teacher, room, extra groups, pupils and weeks).
Optional: `days` (Monday to Friday), `from` and `to` (the board's visible day, 07:00–18:00), `stepMinutes` (5) and `limit` (12, at most 40).

- **Every start of the week gets one answer.** `STANDS` (where the lesson stands now), `CLOSED` (a rule shuts the stretch whatever else
  is there: `FRAME`, `LUNCH`, `GRADE_RULE`, `OTHER_SCHOOL` with the schools' names, or `AVAILABILITY` with the resource it closes),
  `FREE` and `CHANGE` (the judge lets it through, `CHANGE` when the room had to be another: the run carries `rooms`, the room each
  lesson of the unit that moves to another stands in as the judge let it through, and a run is cut where those rooms change, so the board can lay
  the lesson on any square of it with the room that square was judged in; for a `brick` the `lessonId` of `rooms` and of `options[].lessons` is `''`,
  as `subject.lessonId` is null, and `roomAt` of the web asks for it so), `IN_THE_WAY` (exactly one lesson that is free
  to move holds the stretch, named by class, subject, day and clock in `blockers`) and `CROWDED` (several, or a locked one, hold it; the run
  says how many). Starts are returned as runs of one answer per day.
- **The order is the written cost.** Each time the judge accepts is costed with the swap search's own soft measure (the pupils' and the
  teachers' idle minutes, the subject's distribution, the teacher's day), plus the school's wishes (`PREFERRED_FREE` breaks, `PREFERRED_BUSY`
  meets) and a small price for another room. `options` are the best `limit`, best first, with `rank`, the figures before and after, the
  wishes and the room each lesson of the unit would stand in. A tie goes to the earlier time.
- **The judge has the last word.** The query prunes in memory (the swap search's snapshot, one read of the year) and asks `judgeLessons`
  about what survives, in the order of the cost, for 1.2 s at most; a time it had no time for is not painted (`stats.truncated`). A time is
  never called free that the judge refuses, and the prune never loses one the judge lets through.
- **A brick** stands nowhere: it is in its pupils' cohorts, its teacher's week and its post's distribution, but counts for nothing until a
  time lays it, so the figures before are the school without it. A parallel block's brick is placed on its own.
- **Never an undantag.** A time that needs one (E1b) is not offered; the query holds every rule.
- **Held in place by** `src/calendar/possible-times.spec.ts` (the prune against a brute force, the order against a count by hand),
  `possible-times.service.spec.ts` and `scripts/test/probe-mojliga-tider.ts` (every start of the week of every lesson of the judge's fall
  file, over real Postgres: the judge and the query must agree).

### What can lie here, and the room chooser (E3)

Two more questions over the same machinery, both the scheduler's door, both writing nothing.

- `POST /api/v1/master-lessons/what-fits-here` turns the question around: the schemaläggare picked an empty `dayOfWeek` and `startTime` on
  the board, and `candidates` are the lessons that are waiting (up to 200, each `lessonId` or `brick`). A lesson on the tray is a brick
  with its own id, so putting it out moves that lesson and creates no new one. The answer has one row per candidate in the order of the
  request (`FREE`, `CHANGE`, `CLOSED` with the rule, `IN_THE_WAY` with the lesson named in `blockers`, `CROWDED`, `STANDS`, `PLACED` for a
  förläggning's lesson, or `UNJUDGED` when the judge's time ran out) and `fits`, the indices of the ones that fit, best first by the
  written cost, each with its `rank`, figures, wishes and the room it would stand in. A candidate fits only when the judge lets it through.
- `POST /api/v1/master-lessons/room-choices` lists the school's rooms for a `lessonId` or `brick` laid at a day and clock: the free rooms
  the generator would put the lesson in first, ranked (the lesson's own room, then its own kind of room, then the smallest that is big
  enough, then its own building), then the free ones it would not (too small, another type, outside the group's years), then the busy
  ones naming the lesson that stands in them (class, subject, day, clock), then the shut ones (a weekly row on the room, or another school's
  hold, named). Each row has its seats against the pupils the lesson needs. The teacher and the class are not part of this question.
  **The generator's rule for a room is two rules** (`roomAllowed`: the seats, the type, the years; and the school's LOCK rules of rooms,
  `RoomPreference` of kind LOCK: "åk 4:s matte är i Optimisten 4"), and every road to a room asks both through `src/calendar/room-locks.ts`
  (`lockedRoomsOf`, one resolution written once: the rules that reach a lesson are those of its subject whose years contain the lesson's
  whole span, the narrowest wins, equally narrow rules are alternatives, a rule names a room type or rooms). `PossibleWorld.lockedRoomsOf`
  carries it from `worldOf`, one read of the school's rules (one statement for a school with none), to E3's start times (the room another
  free room is looked for in, `CHANGE`), to this chooser (a room the rule leaves out has `allowed: false` and `lockedOut: true`, is not
  ranked, and the page says why), to the swap search's other free room, and to the fill's choice of room (below). A lay (`BOARD_ROOM_NOT_ALLOWED`
  with the reason `LOCK`) and so Ta in ask the same of the room they are given: a client can name any room, and the förläggning's rows the bridge
  writes as lessons are asked too (E4b). With Kemi locked to three rooms no road that CHOOSES a room offers or writes a fourth.
  **The same needs in the proposal and in the write** (g528 L-3): the room is asked for the pupils the lesson has, and a brick that is a lesson on the tray has the pupils of
  its other classes and the ones named on it besides its class (`own-of-lesson.ts`). The proposal chooses the room for those (`worldOf`: `needsOf`), and a lay and
  Ta in ask the room they are given the same: the rule reaches a lesson whose WHOLE span of years lies inside its own, so a wider span reaches fewer rules, and a write
  that asked for the main class alone refused with `LOCK` a room the proposal had just chosen. A single lay reads the lesson's other classes itself, Ta in once for all
  its lessons (three statements, none when no lesson names a room).
  **A rule that leaves no room at all** (g528 L-4): it names rooms that are gone, a room type the school has none of, or rooms too small or of another kind for the class
  (`lockLeavesNoRoom`). The generator refuses the whole run for such a lesson, so the school has a rule to mend. The chooser says it on every row (`lockLeavesNone`; `lockedOut`
  is true of the rooms outside the rule, and "locked to other rooms" would be untrue since there are none), and the fill leaves the brick with its own reason,
  `LOCK_NO_ROOM`, and does not lay it "Utan sal" as it does a brick when no room has the seats at all.
  **The roads where a person names the room are not asked**, as they are not asked the seats, the type or the years either, and to the engine a row with
  a room is a lock, which is a fact: the hand edit (`POST` and `PATCH` of a lesson; the chooser above only says), the one day's room change of a
  calendar lesson, the import of a timetable from another system, the room of an exam sitting (a sitting is no lesson the generator places), and the
  `room.to` of a swap's `apply` (checked to be the school's and nothing more; the proposals a page is given come from the search above, which asks).
  The generator in Bästa möjliga schema prices a lock instead of keeping it, so a lesson there can stand in a room the rule leaves out; the roads above
  always keep it.
- **Held in place by** `src/calendar/room-choices.spec.ts` (against a brute force on the hourly school; and the LOCK rule: `lockedOut`, no rank), `what-fits.service.spec.ts`, `src/calendar/room-locks.spec.ts`, `lay-room.spec.ts` and the
  probes (sk-g, fp-p and the room chooser's), and the
  probe's (mt-f/g): every candidate and every room, over the judge's fall file, held against `POST /judge`.

## Undantag med flit (E1b)

Under a no for the stage's ramtid or the class's meal the administrator may answer **"Lägg ändå"**. It is a question that says what
breaks, and only an administrator (the route's own role) can answer yes. Nothing else can be answered yes to: the teacher, the room,
the class and its pupils, a closed hour, a rule on årskurser, another school's time and the school day are refused with the same code
whatever the request names (decision 5: no forced clash).

- **By name.** `exempt: ['FRAME' | 'LUNCH']` on the PATCH, the create and the läsande frågan (`moves[].exempt`). The judge answers
  EVERY board rule a time breaks (`reasons: 'FRAME,LUNCH'`; `boardCodeOf` of a swap names the first only), so an exemption for the ramtid
  does not hide the lunch: what is named is let through, what is not is still asked. `exempted` says what the answer yes would save,
  `exemptable` whether the refusals are the ramtid and the meal and nothing else. A rule named that the time does not break is saved on nothing.
- **Saved on the lesson.** `MasterLessons.exemptFrom text[]` (`FRAME`, `LUNCH`, a CHECK on the two names; the same column on
  `PublishedLessons`), and the lesson is locked in the same breath (a request that names a rule and says `isLocked: false` is a 400). The
  lesson says it only when it has one (`exemptFrom` in the result, a version's blob, a publication's snapshot): every other lesson is
  the object it was.
- **For the time it was given for.** The trigger `MasterLessons_exemption_ends` takes it away when the day, clock, dates, lock or tray
  of the lesson change, for any writer that does not know the column (a swap's apply, an import, a restore): a writer that decides the
  exemption itself says `app.keep_exemptions = on` for its transaction (the PATCH that answers yes again for another breaking time,
  a discarded draft). The PATCH writes `exemptFrom` itself and answers `EXEMPTION_ENDED` (`params.rules`) when an edit ended one.
  Another time that breaks the rule asks again.
- **Generera and the engine.** An exempt lesson is locked, so Generera keeps it and plans around it. The engine needs nothing for the
  ramtid (a lock may lie outside its class's frame); for the lunch the payload names the lock (`fixedLessons[].exemptFromLunch: true`,
  sent only on a lock whose lesson has the exemption) and the engine no longer refuses a meal the school placed by hand on it
  (`LUNCH_PLACEMENT_COLLIDES`, `FixedLesson.exempt_from_lunch`). A meal the engine lays itself is still laid clear of the lock, and a
  reserved hour of the class is still a reservation. `scripts/test/probe-undantag-motor.ts` shows it against the real engine (by hand).
- **No automat gives one or moves one.** Generera, the swaps and Optimera salar never write the column; a lesson with an exemption is
  locked, so none of them moves it. A block card's members that move lose theirs (the card is judged against every rule and asked of no one's yes).
- **The seams.** A version's blob and its restore, a publication's snapshot and a discarded draft (a changed exemption is a change of
  the draft), the schedule file (the column `Undantag`: `Ramtid | Lunch`; read into another school the import lets through the rules the
  file names and the lesson breaks, never the rast or a clash, and refuses a word that is none of the two) and the publication check
  (`PUB_EXEMPTIONS`, information: the number of lessons and the rule each stands against).
- **Held in place by** `scripts/test/probe-undantag.ts` (the table and its trigger, the PATCH over real Postgres, a version, a
  discarded draft, the schedule file in and out), `src/calendar/lesson-judge.exempt.property.spec.ts` (the same drag with and without a
  name gets the same verdict on every rule but the one named) and `src/calendar/master-lessons.judge.exempt.spec.ts`.

## Klassens lunchrast i elevrymden (E7a, lunchsömmen)

Generera nekar veckan innan någon sökning när de låsta lektionerna lämnar en klass ingen rast om skolans längd inom lunchfönstret en veckodag
(`LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK`), och när en måltid skolan lagt för hand ligger på en låst lektion som når klassen (`LUNCH_PLACEMENT_COLLIDES`). Motorn
räknar **eleverna**: en låst lektion tar fönstret hos varje klass som den nämner och hos varje grupp som delar en elev med den. Domaren höll en lektion bara till sina
egna gruppers luncher, och en nivågrupp eller en halvklass har ingen egen lunch. Därför sa handredigeringen, Möjliga tider, byten, Gör plats, Att lägga, Flera på en gång
och Lägg det som går ja till en lektion som tog två klassers enda rast, *Ta in* och en handflytt låste den, och nästa Generera vägrade veckan. Mätt mot en riktig
databas och motorn (`scripts/test/probe-lunchrast.ts`, en nivågrupp av en elev ur 7A och en ur 7B, lunchfönstret 11:00-12:30 om 30 minuter och en låst lektion 11:00-12:00
för varje klass): på main sa handflytten till måndag 12:00 ja och Generera svarade `LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK`; Möjliga tider lät starten stå, och påfyllningen
lade brickan där.

**Motorn är facit.** `src/common/class-lunch.ts` är motorns kontroll (`_verify_lunch`) som ren aritmetik, och `src/swaps/lunch-break.ts` och
`src/calendar/lunch-break-reads.ts` ger den gatewayens fakta: i minnet för sökningen (`SwapContext.boardRefusal`, så Möjliga tider, byten, Gör plats och påfyllningen) och ur
databasen för handredigeringens domare (`judgeLessons`, så PATCH, POST, Att lägga, Flera på en gång och Ta in). Samma skäl, `LUNCH`, och *Lägg ändå* är vad det var.

- **Vad som är en lås.** De lektioner Generera behåller där de står (`preserved-lessons.ts`: inte parkerade, och handlagda, låsta, med en andra klass eller med namngivna
  elever), och förläggningarna som är lås (låsta, med sal). En lektion Generera lagt och ingen tagit över läggs om av motorn runt låsen och tar ingenting. En lektion som
  landar, ett drag, ett byte, en bricka, är en lås: det är vad handflytten och *Ta in* gör av den. En lektion med datum läses inte (motorn läser året period för period).
- **Det som nekas är det en landning gör.** En klass som redan saknar rast den dagen skylls inte på lektionen som flyttas (*låt stå*), och en bricka hålls inte undan
  den klassen och dagen. En lektion som flyttar lämnar där den stod: i ett byte eller en mängd är det alla lektioner som flyttar, och uppsättningen läses som en.
- **Måltiderna.** En måltid skolan lagt för hand är fast, och räddar sin klass dag från aritmetiken var den än ligger; ingen lektion får ligga på den, i elevrymden. En
  måltid Generera lagt är lös (den läggs om), och den hårda regeln ovanför, att en lektion inte ligger på sin egen grupps måltid som den ligger, är vad den var.
- **Meningen.** Raden säger vilken klass som saknar rasten, vilken dag, hur lång den ska vara och inom vilket fönster, och att **Generera nekar veckan så länge det är så,
  också med *Lägg ändå***: ett undantag för lunchen (`exemptFromLunch`) släpper bara en handplacerad måltid på låset, aldrig aritmetiken. *Lägg ändå* finns kvar, och den som
  väljer det vet vad som väntar. En lektion som ligger på en handplacerad måltid säger det i stället, och där hjälper undantaget.
- **Påfyllningen** lägger aldrig så att en klass blir utan rast (en hård regel: en lagd bricka är en lås för nästa), och *säger* det när en klass saknar rast redan före
  förslaget (`classesWithoutBreak` i förslaget, med klass och veckodag), eftersom Generera nekas för den vad förslaget än lägger.
- **Det som inte är med**, och att det är den tysta sidan: en klass egen stängda timme (en markering att klassen inte är tillgänglig), en servering och en ramtid
  smalnar också av var en rast kan börja, och motorn nekar på dem tillsammans med låsen (`LUNCH_CAUSES_LEAVE_NO_BREAK`, `LUNCH_AVAILABILITY_LEAVES_NO_BREAK`): de läses inte
  här, så en vecka motorn nekar för dem och inte för låsen ensamma släpps igenom. Förläggningarnas domare (`placement-judge.ts`) frågar inte regeln (det gör D1:s varning
  `CLASS_HAS_NO_LUNCH` och Generera, som nekar vid namn). Motorn frågar bara när den har något att lägga (`lessonsLeft`); här frågas en vecka alltid, eftersom en klass utan
  rast är en vecka ingen kan äta i.
- **Hållen mot motorn** av ett orakel: `optimization-engine/tests/test_class_lunch_oracle.py` frågar motorns `_verify_lunch` om 2 500 små världar (två till fyra klasser,
  upp till tre nivågrupper som delar elever med dem, upp till nio låsta lektioner av vilka några ligger utanför femminutersrutan, har två klasser eller udda veckor, ett
  lunchfönster och en rast av egen längd, upp till två handlagda måltider och regler motorn vägrar vid namn) klass för klass och dag för dag, och skriver
  `src/common/__fixtures__/class-lunch-cases.json`; `src/common/class-lunch.spec.ts` frågar gatewayens aritmetik om samma världar och faller på varje skillnad, åt vilket håll
  det än är. Handgjorda mutanter av aritmetiken dödas av det (avrundning ut och in, ett steg fel åt vardera hållet, att inte läsa elevrymden eller lektionens extra klasser, att en
  måltid inte räddar dagen eller inte kolliderar, ett fönster som slutar med dagen, en rast utanför rutan, en helg); de två som först överlevde gav världar med regler
  motorn vägrar vid namn och lås på en helg, och den tredje var likvärdig och är borttagen.
- **Hållen i övrigt av** `src/calendar/lesson-judge.lunch-break.spec.ts` (domaren över en fejkad databas, med vad som läses), `src/swaps/swap-context.lunch-break.spec.ts`
  (sökningens värld, uppsättningar av drag), `src/board-fill/fill-plan.lunch-break.spec.ts`, `src/swaps/lunch-break.spec.ts`, `web/components/schedule/fill-dialog.nobreak.test.tsx`
  och `scripts/test/probe-lunchrast.ts` (i CI utan motor; lokalt med motorn, där Generera frågas före och efter).
- **Statements.** Domaren läser skolans lunchregel (en sats, en gång för transaktionen) och de handlagda måltiderna den veckodagen (en sats) för varje lektion som flyttar;
  bara för en landning i lunchfönstret (eller på en måltid) läses resten: klasserna, de bevarade lektionerna den dagen (varje gång, eftersom en skrivning ändrar dem), grupperna
  och deras elever (en gång för transaktionen). `prisma-adapter-probe.ts` (z): handflytter utanför fönstret +2 (36→38 och 41→43), en POST i fönstret +9 (27→36, 26→35);
  (fp-o): ett förslag +1 (65→66, 85→86) och en Ta in +1 (70→71, 149→150) i skolan utan lunchregel.

## Brickorna och ägandet (E4)

- **Ett lås vid en flytt.** En olåst lektion som flyttas för hand (en annan dag, ett annat klockslag, andra veckor, eller tillbaka från parkeringen) låses av
  `PATCH /api/v1/master-lessons/:id`, och svaret säger det (`lockedByMove: true`): annars lägger nästa Generera om det handen just flyttat. Det gäller inte ett lås som
  begäran själv satte eller tog bort (en låst lektion som flyttas med `isLocked: false` låses upp), inte en lektion som redan är låst, inte en ny sal eller lärare
  (det flyttar ingenting av var lektionen står) och inte en lektion i ett parallellt block, vars lås är blockets (Lås blocket). Sidan säger "Flyttad och låst" och
  ger Lås upp; ett ångrat flyttande tar låset med sig, eftersom ögonblicksbilden bär lektionens lås. Det är också därför Ångra av en parkering inte låser: begäran lyfter lektionen
  av parkeringen med `isParked: false` och säger `isLocked: false`, som ögonblicksbilden gör, och en lektion som läggs tillbaka utan att begäran säger något om låset (Sätt tillbaka, en dragning ur parkeringen) låses.
- **Ett byte låser det det flyttar** (granskaren g486, M-2). `POST /api/v1/swaps/apply` låser varje lektion den flyttar som inte var låst, i samma skrivning, och svaret säger det
  som ett PATCH gör: `lockedByMove: true` och `lockedLessonIds`, de lektioner byten låste (inte en som redan var låst, som den valda lektionen kan vara). Annars lägger nästa
  Generera om bägge där de stod. En låst lektion är en låst partner: Byt och Föreslå hoppar över den, så ett par som bytt plats byts inte igen av en slump.
  **Utom en lektion i ett parallellt block vars andra lektioner byten lämnar olåsta** (granskaren g505, M-1): Generera vägrar ett block där bara några av lektionerna är
  låsta (`BLOCK_PARTLY_LOCKED`), så ett byte som flyttar ett kort av ett block med flera kort låser inte kortets lektioner, och nästa Generera lägger om blocket som förr.
  Ett block läggs för hand med sitt kort (`block-card`), som låser blocket helt. Flyttar byten blockets alla lektioner, eller är de andra redan låsta, låses de som andra.
  **Ångra** är samma flyttar omvända till samma väg, och den tar låset av igen utan något nytt fält i begäran (den äldre webbens Ångra går som förut): en låst lektion
  som inte är den valda flyttas bara om dess senast loggade ändring var den som låste den (olåst före, låst efter) och begäran för den tillbaka dit den ändringen fann den;
  då låses den upp. Ett lås handen satt efteråt, eller en lektion som flyttats sedan, nekas som förut (`SWAP_LOCKED`).
- **Ett blockkort som flyttas låser sitt block** (g486, M-2). `PATCH /api/v1/master-lessons/block-card` skriver bara dag och klockslag till kortets lektioner, men låser sedan
  blocket helt, med `lockBlock`s egen skrivning: varje placerad lektion i varje medlem, och i ett block på samma tider (en lektion på parkeringen låses inte). Det är blockets
  lås och inte kortets, eftersom Generera vägrar ett block där bara några av lektionerna är låsta (`BLOCK_PARTLY_LOCKED`), så kortets lås ensamt hade flyttat vägran till
  nästa Generera. Svaret har `lockedByMove: true` och `lockedLessonIds`; ett kort som släpps där det stod är ingen flytt och låser inget. Att ta tillbaka låset är
  `lockBlock` med `isLocked: false` och de id svaret nämnde: ett ångrat korts flytt tar inte låset med sig.
- **Att låsa eller låsa upp frågar inte klashregeln** (granskaren g461, L-5). Ett PATCH som inte ändrar något domaren läser (dag, klockslag, veckor, lärare, sal,
  klasser, elever) och inte namnger `exempt` flyttar ingenting och krockar inte med något nytt, så en lektion som redan är dubbelbokad kan låsas och låsas upp.
  En ny sal, en flytt och en ny lärare frågas som förut.
- **Ett undantag ges inte åt en lektion på parkeringen** (granskaren g467, L-3): `exempt` på en lektion som redan ligger på parkeringen är 400, och den läsande
  frågan svarar inget undantag för en sådan. Det PATCH som parkerar lektionen får bära `exempt` (webbens Gör om skickar lektionens ögonblicksbild, undantaget med):
  parkeringen frågas inget och tar undantaget, så inget sparas och inget nekas.
- **Veckorna som skickas med är inte veckorna som skrivs** (granskaren g509, M-3). Justera lektion skickar lektionens veckor (`recurrence`, `startDate`, `endDate`) som
  de stod vid varje Spara, och Ångra skickar dem vid varje återställning. Bara veckor som skiljer sig från lektionens egna lämnar en lektion Generera lagt över till
  skolan (`isGenerated: false`; Generera kan inte lägga datum eller udda och jämna veckor utanför en posts egna, så det enda sättet att behålla dem är att lektionen står
  kvar). Dagen är fönstret: samma dag skriven som tidsstämpel (`2026-08-17T23:59:59+02:00`) är samma första dag. En ny sal, en ny lärare eller en flytt med veckorna som de
  stod lämnar lektionen Generera lagd, och sidans mening "Fri för motorn" stämmer därför också efter Spara, för en ny sal, en ny lärare och ett lås som brytaren visar. En
  flytt eller andra veckor ändrar vem som äger lektionen, och meningen läser dem också (granskaren g511, L-3; `web/lib/motor-owner.ts`): andra veckor än lektionens egna
  säger "Låst för motorn: andra veckor gör lektionen handgjord", och en flyttad olåst lektion säger att Spara låser den (en som läsaren låser upp i samma Spara står kvar fri,
  som `locksByMove` säger). Veckor som skrivs om utan att ändras säger fortfarande "Fri". En flytt låser lektionen (ett lås vid en flytt, ovan), och det är låset som
  håller den. En lektion i ett block frågas om sitt block bara när den flyttas. En lektion i ett block som står i inget kort när den flyttas (inget kort att lämna, inget att
  gå med i) får inget lås och lämnas inte över: Generera lägger om blocket, som efter en dragning (ett PATCH har alltid gjort så). Dialogen gjorde den handgjord förut, av
  samma slump som ovan.
- **Hålls av** `scripts/test/probe-brickor.ts` (mot riktig Postgres: en Generera-lektion är inte kvarhållen förrän den flyttats, då är den det, en dubbelbokad
  lektion kan låsas, ett byte låser sina två lektioner och Ångra tar låset av, ett blockkort låser hela sitt block, och Justera lektions Spara lämnar bara över en lektion vars veckor ändrats, br-w), `src/calendar/master-lessons.lock-at-move.spec.ts`,
  `src/swaps/swaps.apply.spec.ts` och blockkortets prov i `master-lessons.service.spec.ts`.

## Veckor på brädet: delning och sammanslagning av en lektions fönster (E6)

En lektions veckor är `recurrence` (alla, udda eller jämna veckor efter ISO-veckonumret) och `startDate`/`endDate` (inklusive; null är läsårets början och slut): `runsOn` i `lesson-recurrence.ts`. Att ändra en lektion "från vecka N" är att dela dess fönster, och att slå ihop två halvor är att lägga ihop två fönster. Den rena delen är `src/calendar/lesson-weeks.ts` (skrivningen, raderna och rutten kommer i nästa steg av E6).

- **En vecka är dess måndag.** Veckonummer upprepas mellan år; `schoolWeeksOfYear` ger måndagarna i de veckor av läsåret som har en skoldag (måndag till fredag) i sig. Ett läsår som börjar en lördag har inte veckan med lördagen med; ett som börjar en onsdag har sin första vecka. Webbens `placement-weeks.ts` har samma regel, och `src/calendar/lesson-weeks.spec.ts` (servern, blocket om fixturen) och `web/lib/lesson-weeks.contract.test.ts` håller de två till en lista (veckorna och de dagar en lektion kör på, också i ett läsår på 53 ISO-veckor med två udda veckor i rad). Fixturen `__fixtures__/lesson-weeks-cases.json` är genererad ur servern: ändras koden avsiktligt regenereras den (`WRITE_LESSON_WEEKS_FIXTURE=1 npx jest src/calendar/lesson-weeks.spec.ts`), aldrig för hand.
- **Delningen är en uppdelning av datum.** `splitWindow(fönster, läsår, från, till?)` delar vid måndagen `från`: första halvan slutar dagen före, andra börjar måndagen, paritet och allt annat ärvs. Med en period (`till`, rundad upp till veckans söndag) blir det tre: före, i perioden och efter. En halva som inte kör på någon skoldag i läsåret utelämnas (en lektion som aldrig hålls), och när ingenting ligger före är det hela lektionen som gäller från `från`, med sin egen första dag orörd. Nekas med `FROM_NOT_A_MONDAY`, `FROM_OUTSIDE_YEAR`, `TO_BEFORE_FROM`, `NOTHING_FROM` (lektionen kör inte på någon skoldag från snittet) eller `NOTHING_IN_PERIOD`.
- **Sammanslagningen** (`mergeWindows`) lägger två fönster av samma lektion som följer på varandra: samma paritet (`RECURRENCE`), inget överlapp (`OVERLAP`: det vore en lektion två gånger i samma vecka) och ingen skoldag i luckan som lektionen skulle ha kört på (`GAP`: en sammanslagning lägger aldrig till en vecka; en lucka av veckor av den andra pariteten är ingen lucka).
- **Klart:** (a) över läsår som börjar lördag till onsdag, i ett år på 52 och ett på 53 ISO-veckor, med alla tre sorters veckor och fönster som börjar före, i och efter snittet, kör exakt en halva varje dag lektionen körde på och ingen halva en dag den inte körde på, mätt dag för dag mot servern egen `runsOn`; (b) dela och slå ihop ger tillbaka lektionen: samma dagar, och samma fönster när ingen halva utelämnats.
- **Lektionens veckodag.** En lektion hålls en dag i veckan, och om en halva körs och om luckan mellan två fönster rymmer en dag lektionen skulle ha kört avgörs av just den dagen. `splitWindow(fönster, läsår, från, till?, dayOfWeek?)` och `mergeWindows(a, b, läsår, dayOfWeek?)` tar veckodagen (1–7) som sista argument, som `meetOnlyInClosedWeeks` gör. Utan den räknas måndag till fredag tillsammans, och då kan en halva behållas som lektionens egen dag aldrig hålls i (en fredagslektion vars fönster slutar en tisdag). Skrivningen (E6-2) ska alltid ge den.

## Säkerhetsnät (E9)

- **En ändring av en lektion nekas med besked när någon annan har ändrat den sedan sidan läste den.** `PATCH /api/v1/master-lessons/:id` tar `expected`: det sidan såg av de
  fält begäran skriver (`dayOfWeek`, `startTime`, `endTime`, `roomId`, `teacherId`, `coTeacherId`, `isLocked`, `isParked`, `recurrence`, `startDate`, `endDate`,
  `extraGroupIds`, `studentIds`, `exempt`, i begärans egna former; `null` är ett svar: ingen sal, ingen första dag). Gatewayen håller `expected` mot lektionen som den står
  **under lektionens radlås, i skrivningens egen transaktion** (`FOR NO KEY UPDATE`, som blockkortets rader; lektionen läses om bara när någon skrev den mellan första läsningen
  och låset: en annan `updatedAt`, eller en sal eller lärare som databasen själv har satt till null när den raderades, `ON DELETE SET NULL`, som inte rör `updatedAt`; låssatsen returnerar de tre nycklarna utan extra sats, g515 L-1). Det en radering tar ur lektionens listor (extra klasser och namngivna elever, en kaskad) syns inte i låssatsen och läses inte om. Det skriver inget över: en begäran som skriver listan med den som raderades nekas av databasens nyckel (`P2003`, 400, ingenting skrivs), och en som inte skriver listan går igenom på listan som raderingen lämnade den (`(sn-j)` i `scripts/test/probe-sakerhetsnat.ts`). Det som skulle göra det till `LESSON_CHANGED` är två räknare i samma låssats (antalet klasser och elever, som en kaskad bara kan minska), och är inte gjort: en kollegas ändring av listan skriver `updatedAt`, och en radering är ingen kollegas val. Ett värde som inte är det sidan läste är en annans ändring: `409 LESSON_CHANGED` med `params.fields` (namnen, kommaskilda, i fast ordning), ingenting skrivs och
  domaren frågas inte. Två skribenter på samma läsning: en skrivs, den andra nekas, aldrig båda (`scripts/test/probe-sakerhetsnat.ts`, sn-b: trettio varv av två samtidiga).
- **Värden och inte tidsstämpel.** Det en skrivning inte får göra är att lägga sitt värde över ett som någon annan ändrat. En kollegas ändring av något begäran inte skriver
  (ett lås, en sal medan lektionen flyttas) är inte i vägen, och sidans egna skrivningar (ett drag som släpps två gånger i rad, ett Ångra) är det lektionen står på då. Dialogen
  skriver alla sina fält och nämner dem alla: en kollegas ny lärare läggs inte tillbaka av en Spara som ändrade salen (sn-d).
  Ett fält som begäran själv skriver till det värde som redan står är inget som skrivs över, vad sidan än såg: en Spara som skickas två gånger och ett lås som en kollega
  också har satt är ingen krock (sn-g; granskaren g515).
- **Utan `expected` skrivs begäran som förut.** Mobilen och en äldre webb skickar ingen, och de tar inget lås i förväg: bara en begäran som nämner vad sidan såg kostar ett
  uttalande till (radlåset). Fältet är additivt; en gateway som är äldre än webben nekar det med 400 (`forbidNonWhitelisted`), så gatewayen går före webben.
- **Webben** (`web/lib/lesson-expected.ts`, `lesson-changed.ts`): ett drag, en dialog och en Gör om skickar det de läste av de fält de skriver; ett Ångra hålls mot det lektionen
  hade efter skrivningen (gatewayens svar, så ett lås servern satte inte väntas på) och ett Gör om mot det före. Ett nej berättas som vad det är: lektionen läses om och läggs i
  schemat, toasten säger vad den har blivit i de fält som nämndes ("Nu är den: tisdag 10:00–11:00, sal A12"), att ändringen inte gjordes, och erbjuder **Gör om min ändring** på
  lektionen som den står nu. Ett Ångra som möter det är ett Ångra som inte går, och steget tas ur historiken så att de äldre inte stängs bakom det.
- **Dagar som inte är ÅÅÅÅ-MM-DD** (granskaren g511, L-6). Valideringen tar ISO 8601:s andra former (`20260817`, `2026-W34-1`, `2026-229`) som datum, och de gav 500 när
  lektionen berättades. De är nu `400 LESSON_DATE_FORM`, från både PATCH, POST och den läsande frågan; en dag med klockslag efter sig är fortfarande en dag.
- **Historiken som en lista.** Versioner-dialogen har ett infällt avsnitt, "Det du har gjort i den här sessionen (N)": sessionens steg, det nyaste först, med klockslaget och vad steget gjorde med ord
  ("Matematik 7A: flyttad till tisdag 10:00–11:00, sal A12, låst", "Låste 3 lektioner", "Ny lektion: …", "Borttagen: …"). Sidan skickar stegets innehåll som data (`HistoryEntry.meta`, `at`) och orden
  står i den lata dialogen (`components/schedule/history-list.tsx`), inte i sidans kod. **Gå tillbaka hit** ångrar allt efter steget, ett i taget, genom samma Ångra som verktygsfältets och Ctrl+Z:
  domaren, revisionsspåret och en kollegas ändring som gör ett steg omöjligt (`LESSON_CHANGED`, ovan) svarar som där, och det första steg som inte går stoppar vandringen och säger varför; det som redan
  är ångrat står kvar. Ett ångrat steg står kvar i listan, märkt "ångrad", med **Gör om hit**. Längst ner står "Så här såg schemat ut när du började". En återställning av en version tömmer listan,
  som den tömmer Ångra.
- **Ett Ångra före svaret** (`history.write` i `web/lib/use-schedule-history.ts`). Schemat ritar en ändring direkt och svaret dröjer någon sekund. Ett steg som lades i historiken först när svaret
  hade kommit fanns inte för ett Ctrl+Z innan dess, och det tog då tillbaka ändringen FÖRE den, ibland på en annan lektion. Varje skrivning går därför genom `history.write(async (push) => …)`:
  - Ett Ångra väntar på de skrivningar som är på väg och tar tillbaka det som **påbörjades sist** före trycket. Det kan vara en skrivning som väntar på svar, eller ett steg som redan är klart om
    det påbörjades efter den (g587 M-1). Nekas det, eller ändrade det inget (ett lås på ett block som redan var låst), ångras inget: aldrig ett äldre steg i dess ställe.
  - Ångra och Gör om väntar **högst 30 sekunder**. En skrivning som aldrig svarar (ett nät som dött utan att säga det) stänger annars Ångra, Gör om och *Gå tillbaka hit* tills sidan laddas om.
    Därefter ångras inget äldre och inget görs om, för skrivningen kan fortfarande gå igenom. Ett **nyare** steg än den tas ändå tillbaka. Begäran avbryts aldrig.
  - Ctrl+Z gör ingenting medan en **modal** dialog är öppen: schemat bakom går inte att nå, och dialogen kan vara en fråga som skrivningen väntar på. Radix ritar överlägget bara för modala
    dialoger, och det bär `data-modal-overlay`. *Byt plats* och *Ta in* är inte modala (`modal={false}`), så där fungerar Ctrl+Z som vanligt.
  - *Gå tillbaka hit* frågar en gång till när ett Ångra väntade på en skrivning som nekades. Stegen som är klara finns kvar att gå över.
  - Utan steg och utan att tömma historiken skriver mängdändringens *Byt sal*, *Byt lärare*, *Parkera* och *Lås* (de har ett eget Ångra) och **Lås upp** i notisen efter en flytt. Ett Ctrl+Z medan
    de sparas tar steget före. `expected` gör att ett äldre steg nekas om det rör samma fält.
  - Ett steg står där dess skrivning **påbörjades**, i vilken ordning svaren än kommer.
  - Gör om väntar på samma sätt. Ett ångrat steg kan göras om bara så länge inget nytt har gjorts sedan Ångra **trycktes**, också om det nya svarade medan Ångra väntade.
  - En skrivning vars svar kommer efter att historiken har tömts (ett annat läsår, en återställning, ett byte) lämnar inget steg i den nya.
  - Frågan före en ändring i Direkt ställs **runt** skrivningen: det som väntar på en människas svar är ingen skrivning på väg. Ta bort flera är undantaget: hela följden av begäranden, med frågorna
    i den, är en skrivning, så ett Ångra under tiden tar tillbaka alla.
  - Placeringar använder `push` som förut: den sidan sparar en ändring i taget och svarar på ett Ångra under tiden att den sparar. `web/lib/schedule-history-writers.inventory.test.ts` håller
    listan över det som får göra så, med skälen. Reglerna hålls av `web/lib/use-schedule-history.write.test.ts`, och i webbläsaren av `web/e2e/timetable-board.smoke.spec.ts`, som håller inne svaret.
- **Hålls av** `src/calendar/master-lessons.expected.spec.ts`, `test/lesson-changed.e2e-spec.ts` (koden och `fields` når klienten), `scripts/test/probe-sakerhetsnat.ts` (mot riktig
  Postgres, i CIs Database-jobb) och webbens `lib/lesson-expected.test.ts` (som läser gatewayens fältlista som text), `lib/lesson-changed.test.ts` och `use-undoable-edits.test.ts`.

## Vem lektionen gäller når de publicerade raderna (E9, beslutet ~16:45 och ~17:40)

En publicerad rad bär en egen kopia av vilka fler som går på den: `CalendarLessonGroups` (de extra klasserna) och `CalendarLessonStudents` (de namngivna eleverna), skrivna när raden läggs ut (`CalendarService.materialise`). Row security och varje läsare som går via raden (närvaro, registret, aviseringar, täckningen, SS12000, utskrifterna) tar klasserna ur kopian, så en lektion som fick en extra klass genom `PATCH /master-lessons/:id` (`extraGroupIds`, `studentIds`) lämnade alla sina rader utan klassens kopia: mätt 43 rader och 0 kopior, kvar efter en andra publicering, och klassens elever såg inte lektionen. Hur en grupp blir elever (`Users.studentGroupId`, `StudentGroupMembers`) är en annan sak och rörs aldrig: kopian säger *vilka grupper*, enrollments *vilka elever i dem*.

- **Raderna följer med** (`src/calendar/lesson-audience.ts`, `rewriteAudience`). Reglerna är de en handredigering som flyttar rader redan följer: bara en rad som **bär det grundschemat höll före ändringen** (båda kopiorna lika med den gamla mängden; en rad vars kopia någon har ändrat behåller sin), bara en **kommande rad som är planerad eller inställd, utan närvaro** (`rewritableRowsSql`; en inställd rad skrivs om för att den ska ha lektionens publik den dag den ställs in igen; **en rad med närvaro och en i det förflutna behåller sina deltagare**: de visar vem som var där), och bara **kopian**: vikarie, sal, anteckning och lektionslogg ligger på raden och rörs inte.
- **Elevflytten (Elevens lektion för dagen).** En `CalendarLessonStudents`-rad med `moveId` är ankomsten av en elev som flyttats hit för dagen; flytten äger raden, och en `DELETE` av den raderar flytten (`CalendarLessonStudents_arrival_goes_with_the_move`). Ankomsterna hålls därför **utanför både jämförelsen och omskrivningen** (`moveId IS NULL`). Men en elev som både flyttats hit och nämns av lektionen ska stå kvar när flytten tas bort, så raden byter ägare: nämns eleven efteråt blir ankomsten en **kopia** (`moveId` nollställs; flytten står kvar och döljer eleven från sin ursprungslektion, en Ångra lämnar eleven på raden), och slutar lektionen nämna eleven blir kopian **ankomsten igen** (`moveId` = flytten, som förut). Den andra ordningen, eleven nämnd först och flyttad hit sedan, kan inte uppstå: en rad per elev och lektion (`UNIQUE`) och `lesson_pupil_move` nekar med `LM409`. Provat i båda ordningarna: `(dc2)`–`(dc4)`. **En flytt vidare från en lektion som tagit över ankomsten** (g551 L-4, `lesson_pupil_move`, migreringen `20270316090000`): flytten bär eleven på `p_from` bara så länge ankomstens rad är flyttens. Är raden lektionens egen är `p_from` där eleven är, flytten vidare görs därifrån och den första flytten står kvar, så eleven är flyttad från lektionen som nämner dem och står på en lektion. Förut togs den första flytten bort och kopian blev kvar: eleven stod på lektionen som nämner dem och på den de flyttats vidare till. Tar lektionen över raden medan flytten väntar på lektionernas lås svarar dörren `LM409` (`LESSON_MOVE_CHANGED`, försök igen), som för en flytt som ändrades. Provat som API-rollen mot databasen (`(lm-i)`, och `(lm-j)` för tävlan: en lektion som tar över raden medan flytten väntar på låset) och i RLS-sviten (avsnitt 395). **Flyttarna av en elev är därmed en väg** (S>E, E>T), och databasen håller den som en väg: en flytt går inte **till** en lektion eleven redan flyttats ifrån (S>E, E>T, T>S lämnade eleven på ingen lektion alls) och inte **från** en som eleven redan flyttats ifrån, och en Ångra tar inte bort en flytt som eleven flyttats vidare ifrån (Ångra av S>E medan E>T står lämnade eleven på S och på T): den senaste flytten ångras först, så går man tillbaka steg för steg. Alla tre nekas med `LM409` `LESSON_MOVE_EXISTS` ("Eleven är redan flyttad från lektionen."), som dörren redan svarar. Provat i `(lm-k)`, `(lm-l)` och RLS-avsnitt 395.
- **Direkt:** i `update()`, i samma transaktion. Bara en **lista som ändringen ändrar** skrivs (jämförd i minnet mot lektionen som sidan läste: en dialog som skickar båda listorna varje gång skriver ingen och skriver över ingen kollegas ändring). Ändras en lista läses den **om under lektionens radlås** (`FOR NO KEY UPDATE` i ett uttalande, listorna i nästa: ett uttalande som väntat på låset ser annars listorna som de var före den andras skrivning) innan den jämförs och skrivs. Två ändringar av listorna på en gång gjorde raderna fel i 5 av 5 försök (den andra jämförde mot listan den läst före den första); med omläsningen är det 0 av 5 (`(dl)`). Årets redigeringslås hålls redan, så ordningen är årets, lektionens och radernas. Skolans fråga (P5) ställs när det når familjer, och kastet rullar tillbaka allt. `propagate: false` följs. Skrivningen är högst åtta uttalanden: raderna hålls `FOR UPDATE` i id-ordning i ett uttalande, urvalet (planerad, utan närvaro, bär det gamla) görs i nästa, så att en närvaro som registrerades precis före låset syns (`(dg)`), därefter ett par per sort som ändrats (för eleverna två till för ankomsterna).
- **En ändring som inte flyttar lektionen rör inte raderna.** `propagateTemplateChange` skriver sal och tid på **varje** kommande rad vid varje `PATCH` och räknar alla som flyttade, så ett lås, en anteckning eller en ändring av bara deltagarna nollställde en sal någon gett en rad för en dag, ställde skolans fråga (P5) och sa till klassen att schemat ändrats, fast ingenting flyttats (mätt: 43 rader flyttade av ett lås). Nu skriver och räknar den alla rader bara när **platsen** ändrats (dag, klockslag, sal, lärare, veckor). En ändring som inte flyttar något **tittar ändå på raderna** (`onlyDrift`), eftersom varje ändring förr läkte rader som kommit isär från lektionen (en tidigare ändring med `propagate: false`, eller en lektion som parkerats medan dess rader stod kvar): bara en rad vars klockslag inte är lektionens, och bara en rad som inte längre står på lektionens veckor, skrivs eller tas (aldrig en rad en klasslärare har flyttat för en dag: en publicerad `OCCASION_MOVE` är personens beslut för den dagen), och bara de räknas, så att skolans fråga ställs och klassen får besked exakt när en rad ändrats. **Salen rörs inte** (en sal någon gett en rad för en dag är ingen avvikelse). Samma plats och rader som stämmer: ingen fråga, ingen rad skriven och inget besked; en parkerad lektion som läggs tillbaka på sin gamla plats (Ta in) är det vanligaste fallet. `(dk)`, `(dk2)`, `(fp-g)`.
- **Raderna skrivs i mängd** (E9, satserna per rad). `propagateTemplateChange` (Direkt, Utkast och mängd) skrev en lektions rader en i taget: en `UPDATE` för varje rad och, för en ny lärare, en `DELETE` och en `INSERT` till, så 43 rader var 129 uttalanden och en ändring av lärare på 20 publicerade lektioner 3 121 (15,6 s vid 5 ms, över taket på 15 s). Nu avgörs varje rad i minnet med samma regler som förr (vikarie, en sal någon gett raden för en dag, rader som inte får röras, stängningar och lov i Utkast), och raderna skrivs tillsammans: datum, klockslag och sal i en `UPDATE … FROM unnest(…)`, och LEAD-läraren i en `DELETE` och en `INSERT` (i Direkt skyddad mot en vikarie och mot att läraren redan står på raden, i uttalandet självt). **Antalet uttalanden beror inte på antalet rader**: ändringen av läraren på en lektion med 43 publicerade rader är 35 uttalanden i hela `update()`, som för en med 6 rader (`(pc)`), och en mängdändring (`MassEditService`) av 20 lektioner med 44 publicerade rader var och nya lärare är, mätt, 562 uttalanden för frågan, 577 för skrivningen och 597 för ångran (förut 3 106, 3 121 och 3 141): cirka 6 s vid 10 ms. Att det är samma utfall rad för rad visas av `scripts/test/probe-propagera.ts`, som kör den gamla funktionen (en kopia av den som den var, `legacy-propagate-template.ts`) och den nya på samma slumpade världar, var och en återrullad, och jämför hela tabellerna (`CalendarLessons`, `CalendarLessonTeachers`) och svaren.
- **Raderna hålls i id-ordning före skrivningen** (E9, g558 L-3, L-4, L-6). Mängdsatserna nådde raderna i planens ordning, och planen följer statistiken: med färsk statistik gick `propagateTemplateChange` i dödläge mot `lockLessons` (en vikaries beslut, en frånvaro, en förfrågan: en `FOR UPDATE` per rad, i id-ordning) i 30 av 30 rundor på en lektions 120 rader, med gammal statistik (`reltuples` 5) i 0 av 30, där planen råkade gå i id-ordning. Nu hålls de rader som funktionen ska skriva eller ta bort i **ett** uttalande före det första skrivande (`SELECT "id" … WHERE "id" = ANY(…) ORDER BY "id" FOR NO KEY UPDATE`, som publiceringen gör i `draft-publish.ts`), så de köar bakom varandra i stället för att korsa: 0 dödlägen av 30 med färsk statistik och med gammal, i Direkt och i Utkast. Det kostar **ett uttalande till per lektion som skriver eller tar rader** (en mängdändring av 20 lektioner tar 20 uttalanden till). En rad som någon tog bort sedan den lästes hålls inte, och lämnas då utanför det som skrivs, tas och räknas (`moved`, `cancelled`, `movedIds`, `removed`, dagoperationerna): förut räknades den som flyttad fast `UPDATE` inte rörde den, och en ny LEAD skrevs mot en rad som inte fanns (främmande nyckel, 23503, en 500). Ett rått uttalande som möter en unik nyckel (23505) eller en främmande nyckel (23503) är P2010 och inte P2002 eller P2003; `rethrowPrismaError` svarar nu båda som en modellanrops motsvarighet, 409, och inte 500. Och `restore-calendar.ts` stämplar `updatedAt` med API:ts klocka när en återställning flyttar rader (kalenderflödets SEQUENCE stod förut still); `src/calendar/calendar-lesson-raw-updates.inventory.spec.ts` håller listan över råa `UPDATE "CalendarLessons"` och kräver att varje skriver `"updatedAt"` från ett värde API:t ger, inte från `now()`. Beviset mot databasen är `(pl)` och `(pv)` i `scripts/test/probe-propagera.ts`.
- **Utläggningen skrivs i mängd** (E9, `CalendarService.materialise`, `src/calendar/materialise-writes.ts`). Första publiceringen av ett helt läsår lade ut varje rad med en nästlad `create` (rad, lärare, extra klasser, namngivna elever och en läsning, cirka fyra uttalanden), en lunch för varje klass och dag med en `upsert` och en rast för varje klass, dag och rast med en `create`, allt i publiceringens ena transaktion på 120 s. Mätt som API-rollen (`scripts/test/probe-utlaggning.ts`, 25 lektioner i veckan per klass över 43 veckor): **sex klasser (6 510 rader) tog 66–74 s och 25 700 uttalanden (3,9 per rad), vid 5 ms per uttalande 129 s; tolv klasser och uppåt föll vid 120 s**, i Direkt och i Utkast. Nu avgörs varje rad i minnet som förr (stängningar av läraren, salen och klassen, lov, parkerade lektioner, redan lagda rader, lunchens och rastens veckor) och skrivs tillsammans: ett uttalande för raderna, ett för lärarna (LEAD före ASSISTANT), ett för de extra klasserna, ett för de namngivna eleverna, ett för måltiderna (`ON CONFLICT (studentGroupId, date) DO UPDATE`: en måltid ersätts, som `upsert` gjorde) och ett för rasterna, alla över `unnest` av arrayer i bitar om 10 000 rader. Innehållet, triggrarna (SS12000:s versionsuttalanden är statement-triggrar över övergångstabellerna, så de går en gång per bit och inte per rad) och svaret är oförändrade; att tabellerna blir *exakt* samma visas av `scripts/test/probe-utlaggning-lika.ts`, som lägger ut samma slumpade världar med funktionen som den var (en kopia av filen) och som den är, var och en återrullad, och jämför hela tabellerna rad för rad.
- **En publicering av ett läsår i taget** (g560 M-3, `claimYearPublication` i `src/publication/publish-mode.ts`). En publicering läser raderna som redan ligger och lägger resten. I Utkast håller den publiceringslåset exklusivt, men i Direkt bara den delade sidan, så två publiceringar av samma läsår samtidigt läste båda att inget låg och lade **varje lektion två gånger** (i en skola med raster föll den andra i stället på rasternas nyckel). Nu tar `POST /publications`, den gamla vägen och `CalendarService.publish` läsårets publicering **före allt som publiceringen avgör efter i sin egen transaktion** (grundschemat, tidigare publiceringar, versionen). Det som läses före, i transaktioner av sina egna (granskningarnas läsning av grundschemat, timplanen och bemanningen, och den gamla vägens läsning av skolans inställning), ändras inte av en publicering. Låset **försöks en gång och ingen väntar på det**: den andra får `409 PUBLISH_IN_PROGRESS` direkt, **också i Utkast**, där den förut väntade på publiceringslåset (högst tio sekunder) och sedan gick igenom eller fick `409 PUBLISH_STALE`. Därför står ingen publicering och väntar med en anslutning, och låset kan inte ingå i ett dödläge. Det hålls tills transaktionen är slut: en publicering som Prismas gräns på 120 s har stoppat svarar först när uttalandet den var i är klart, och en process som dör mitt i ett uttalande lämnar läsåret hållet tills uttalandet är klart (databasen märker en stängd anslutning direkt bara när den väntar på nästa uttalande, och annars var `client_connection_check_interval`). Den som får låset läser det den förra publiceringen sparade, så en förhandsgranskning som gjordes före den svarar `409 PUBLISH_STALE`. Förhandsgranskningen rullas tillbaka och tar inte läsårets lås (i Utkast tar den, som förr, skolans publiceringslås exklusivt). Påfyllningen tar inte läsårets lås: den håller publiceringslåset exklusivt, som en publicering i Utkast. Provat i `scripts/test/probe-utlaggning-samtidig.ts`.
- **Besked:** mottagarna är **summan av dem före och dem efter**, en gång per person (`NotificationsService.recipientsPerLesson` före och efter, deltagarna som de var under låset): de som kommer, de som lämnar och de som stannar. Eleverna i en borttagen klass får veta att lektionen är borta ur deras vecka. Förut fick bara efter-mängden besked, och bara om en rad flyttats eller tagits. (`(df)`)
- **Utkast:** `update()` skriver inget (det är ett utkast). `carryDraft` jämför deltagarna för samma id **per segment mot den publicerade bilden** (`PublishedLessons.extraGroupIds` och `studentIds`), i ett andra pass efter flytten, och skriver om kopian över segmentets datum; `slotChanged` är orörd. `DraftCounts.audience` är radantalet (inte lagrat på publiceringen) och `tellClasses` säger till summan av före och efter. **Ögonblicksbildens arrayer minns en borttagen elev eller grupp** medan raderna förlorade dem med personen (`ON DELETE CASCADE`): före jämförelsen filtreras de mot det som finns, annars ser varje rad ut som handändrad och ingen skrivs om. Kassera ett utkast före publiceringen ändrar inga rader.
- **Återställningen och importen skriver aldrig om en befintlig lektions deltagare:** `lessonKey` gör en lektion med andra deltagare till en annan lektion, som ersätts (Direkt: raderna tas och familjerna får besked; Utkast: raderna antas inte, se nästa punkter) och läggs ut med rätt kopia; importen skapar bara nya lektioner. Ingen rad överlever med en gammal kopia (`(dj)`).
- **Publiceringen i Utkast antar en inspelad rad bara när deltagarna är lika** (g543 L-6, `settlePendingRemovals`): en lektion som raderats och gjorts om med andra klasser eller elever antas inte med de gamla raderna, utan tas.
- **Publiceringen klarar en stor skola** (E9). En skola som gör om sina lektioner i Utkast (en omgenerering) spelar in varje kommande rad, och publiceringen avgör dem alla i sin ena transaktion på 120 s. Tre saker begränsade den, alla mätta: läsningen laddade raderna med lärare, klasser och elever som relationer, och Prisma binder ett id per rad för var och en (databasen tar 32 767, så 51 840 rader föll på läsningen); varje adoption var en egen `UPDATE`, 7 ms per rad, så 120 s tog slut vid cirka 16 000 rader; och id:na som skulle släppas och tas gick i en `IN`-lista med en bindning var. Nu läses raderna i ren SQL (id:na på en gång, sedan detaljerna en bit id:n i taget, **utan join mellan posten och kalendern**), matchas i minnet mot mastrarna med ett index på (ämne, klass, veckodag) (`src/publication/pending-rows.ts`, ren och enhetsprovad) och skrivs med mängduttalanden: adoptionerna som en `UPDATE` över `unnest`-listor, 10 000 rader i taget, släppandet och borttagandet som `= ANY(lista)`. Bundna parametrar är ett fåtal vilken storlek skolan än har.
  - **Planen är det som är lätt att missa.** Posten spelas in i samma transaktion som omgenereringen och har därför ingen statistik när publiceringen läser den; planeraren tar den för en rad och valde en nästlad loop som skannade skolans hela datumintervall av `CalendarLessons` en gång för varje inspelad rad (26 040 rader: 340 miljoner buffertläsningar, 151 s i ett uttalande; mätt med `auto_explain`). Därför läses posten och kalendern i två uttalanden som var för sig slår upp rader på nyckel. Samma sak gällde adoptionens `UPDATE`: under row security nästlade planeraren de 10 000 `unnest`-raderna mot skolans rader (260 miljoner jämförelser, 75 s för en bit), så uttalandet planeras utan nästlade loopar (`SET LOCAL enable_nestloop = off` runt det) och med `c.id = ANY(…)` bredvid joinen.
  - **Mätt** (`scripts/test/probe-stor-skola.ts`, en omgenerering som inte ändrar något, lasten på värden bredvid): 8 680 rader 53,7 s och 8 783 uttalanden förr, 1,7 s och 104 nu; 26 040 rader föll på transaktionens 120 s förr, 5,1 s och 116 uttalanden nu; 60 760 rader föll på bindgränsen förr, 15,7 s och 139 uttalanden nu (värdens belastning 7–8).
  - **Kvar, mätt:** de rader som *inte* antas (en lektion som fått en annan publik eller en annan plats) tas och läggs ut på nytt, och det var `CalendarService.materialise` som lade ut dem, ett `INSERT` för raden, ett för lärarna, ett för klasserna och en läsning för varje rad (cirka fyra uttalanden, 12 ms per rad), och borttagandet raderar rad för rad med sina kaskader (4 ms per rad). Med en tiondel av 60 760 rader ändrade (6 084 rader tagna och lagda på nytt) tog publiceringen 110 s och 25 173 uttalanden. Utläggningen är nu mängduttalanden (*Utläggningen skrivs i mängd*, ovan); **borttagandet står kvar**: ett `DELETE` över många rader kostar cirka 5 ms per rad i sina kaskader över tolv tabeller och SS12000:s gravstenstrigger (60 760 rader med en tiondel omlagda: 41,1 s och 143 uttalanden), och är den gräns som återstår.
- **Ingen tvilling** (g549 L-2, och beslutet ~22:10): en rad som **inte får tas** (inställd, med närvaro eller påbörjad) och står på tiden för en lektion som gjorts om med andra deltagare **antas av lektionen som nu gäller**, så publiceringen lägger ingen andra rad på samma tid för samma klass (förut stod en inställd och en ordinarie lektion bredvid varandra). Vad raden bär sedan beror på vad den är. **En kommande inställd rad utan närvaro** är kvar inställd (en inställning är dagens beslut: status, anledning och anteckning rörs inte) men **får lektionens deltagare**, så den dag den ställs in igen säger den vilka lektionen gäller, och klassen som lektionen gavs ser den som inställd redan nu. **En rad som påbörjats eller har närvaro** säger vad som hände och vem som var där: den behåller de deltagare den har, och bara den räknar fyndet `PUB_ROWS_KEPT` (information, aldrig en fråga). Priset för den senare är att de som lektionen nu gäller inte har någon lektion den dagen (raden bär inte deras klass), och att de som den gällde ser raden som den var. Kopian skrivs av `rewriteCopies` (`src/calendar/lesson-audience.ts`) med mängduttalanden: för varje bit om högst 5 000 rader ett urval (raderna väljs om på tid, status och närvaro, så en rad vars närvaro kom efter läsningen lämnas som den var) och högst fyra skrivningar (klasser av och på, elever av och på), alltså högst fem uttalanden och två `SET LOCAL` för en bit, inte ett för varje rad. (Åtta uttalanden är handredigeringens `rewriteAudience`.) `(tk)`, `(tm)`
- **`PUB_DAY_OPS_LOST` säger allt som försvinner med de rader publiceringen tar** (g549 L-1): vikarie, **ändrad sal** (mot salen lektionen publicerades med: ögonblicksbilden för publiceringen som gällde den dagen), **elevflytt** (`LessonPupilMoves`, båda hållen), **lärarfrånvaro** (`TeacherAbsenceCovers`), **öppen vikariefråga** (`CoverRequestLessons.open` i en `OPEN` fråga), **flyttad lektion** (en klasslärares publicerade `OCCASION_MOVE`), anteckning och lektionslogg (`src/calendar/lost-day-operations.ts`, ett uttalande över alla rader). `(tj)`
- **SS12000:** en ändring, ingen gravsten: kopians `DELETE` och `INSERT` ger en ny version av händelsen (och mastrarnas `MasterLessonGroups` en ny version av aktiviteten, i Direkt), i Utkast efter publiceringen (`(di)`).
- **Kvar:** en rad som har hänt eller har närvaro och står på tiden för en lektion som gjorts om (`PUB_ROWS_KEPT`) skrivs inte om: den behåller de deltagare den har, så de som lektionen nu gäller har ingen lektion den dagen. (En inställd rad skrivs om, se *Ingen tvilling*.) Rader som redan är fel i produktionen rättas aldrig med en fri `UPDATE`: samma väg, när antalet är känt.

Provas mot riktig databas i `scripts/test/probe-deltagare-pa-rader.ts` (`(da)`–`(dl)`; en elev som ser lektionen *som eleven*, genom row security) och `scripts/test/probe-utkast-antagande.ts` (`(ta)`–`(tk)`), och enhetsprov i `src/calendar/lesson-audience.spec.ts`, `src/calendar/master-lessons.service.spec.ts` och `src/publication/pending-rows.spec.ts`; stor skola: `scripts/test/probe-stor-skola.ts`.

## Skriv in förläggningarna (E4b)

En skola som har förlagt lektioner och inte får Generera att gå klart behöver ett schema att arbeta i. `POST /api/v1/placement-write-in` (`{ academicYearId }`) skriver årets förläggningar
till grundschemat som de lektioner Generera hade skrivit ur dem, och frågar inte motorn. `GET /api/v1/placement-write-in?academicYearId=…` svarar vad en skrivning skulle göra utan att
skriva något (varje administratör får läsa det, skrivningen är schemaläggarens som en handredigering). Svaret har `lessonsWritten`, `lessonsReplaced`, `postsWritten`,
`calendarLessonsRemoved`, `safetyVersionId` och `notWritten`.

- **Vad som skrivs.** En förläggning som veckan håller (samma dom som brädet och Generera ger, `RequirementPlacementsService.judgedYear`, mot de lektioner Generera behåller och mot varandra) och som
  anger en sal. Lektionen är postens vid radens dag, klockslag, sal och veckor, **låst, Genereras egen och märkt från en förläggning** (`placedLessonWritesOf`, den enda platsen utanför hämtningen som gör en
  förläggning till en lektion), så nästa Generera skriver om den ur raderna som de då står och en handredigering kan inte flytta den (`LESSON_IS_PLACED`).
- **Vad som lämnas, med skäl i `notWritten`.** `REFUSED`: veckan håller inte raden (domen följer med; en krock nekar båda raderna, som Generera nekar hela körningen), eller generatorn skulle inte ta salen (`verdict.reason` är då `BOARD_ROOM_NOT_ALLOWED`, med salen och `reason` `SEATS`, `TYPE`, `YEARS` eller `LOCK`: färre platser än elever, en annan sorts sal än ämnet kräver, årskurser salen är avstängd från, eller skolans LOCK-regel för ämnet och klassens årskurser nämner andra salar). Det är samma regel som en läggning i den salen nekas med (`roomAllowed` och skolans LOCK-regler, `placement-room-refusal.ts`): ett lås med sal frågar motorn inget om salen, men en lektion bron skriver för hand hålls till läggningens regel. Salarna frågas för alla raderna på en gång. `NO_ROOM`: raden lämnar salen åt motorn,
  och bara motorn väljer sal. `BLOCK`: ett blocks förläggningar är motorns (ett lås i ett block är ett delvis låst block). De ligger kvar som förläggningar och Generera lägger dem.
- **Vad den ersätter.** De lektioner en tidigare körning skrev ur förläggningar för en post bron skriver för, som Generera raderar dem före sin skrivning: en rad som flyttats skrivs inte bredvid sin gamla lektion.
  Det som svarar en rad bron inte skriver (motorns sal, eller en rad som slutat hålla) står kvar, tid för tid, annars tar bron bort det bara motorn kan lägga tillbaka. En post bron inte skriver för rörs inte.
  En lektion som redan är precis det raden skulle skriva (samma lärare, sal, klockslag och veckor) lämnas, och raden skriver ingen kopia: en andra skrivning över samma rader ändrar ingenting
  (inga nya id, ingen version, ingen loggrad, inget i kalendern).
- **Hur.** Som varje omskrivning av året: läget, sedan årets regenereringslås (exklusivt, högst 5 s, annars `409 SCHEDULE_BUSY`), sedan läsningarna den bestämmer av, en återställningspunkt (en version, som ett byte tar en),
  kalenderns daterade lektioner för de ersatta från skolans idag (i läget Direkt, som en regenerering), ersättningen, skrivningen och en loggrad per lektion som gick (`DELETE`) och per lektion som kom (`CREATE`).
  Säges efter commit som en ändring av mastertidtabellen.
- **Direkt frågar först** (P5, beslut 8; granskaren g505, M-2). De daterade lektioner skrivningen tar bort från kalendern är publicerade lektioner som når elever och vårdnadshavare, så en skrivning som
  tar bort några i en publicerad period ställer samma fråga som en handredigering, en gång (`requireDirectReachAnswered`, med antalet borttagna): `409 DIRECT_REACH_UNANSWERED`, och inget skrivs.
  En skrivning som inte når någon publicerad lektion frågar aldrig.
- **Hålls av** `src/requirement-placements/placement-write-in.spec.ts` (vad som skrivs, lämnas och ersätts), `placement-write-in.service.spec.ts` (ordningen, förhandsvisning, utkast, 409),
  `test/placement-write-in.e2e-spec.ts` (vägarna och vem som får), `scripts/test/probe-skriv-in.ts` och `probe-skriv-in-direkt.ts` (mot riktig Postgres, i CI) och, för hand mot en riktig motor, `scripts/test/probe-skriv-in-motor.ts`:
  Generera, körd efter bron, skriver samma lektioner ur samma rader, och bron efter Generera ändrar ingenting.

## Versionerna (E9)

- **En flytt är en rad.** Ett schema har inga lektions-id i en version (en version bär mallarna och inga id:n, så en återställning kan inte säga vilken lektion som är vilken på annat sätt än vad den är), så "samma lektion" läses av vad den är: ämne, klass,
  lärare, medlärare, veckor, andra klasser och namngivna elever (`web/lib/version-diff.ts`, ren och provad för sig). Två lektioner som är lika i allt detta men står på en annan dag
  eller ett annat klockslag, eller på bricklådan och inte, är **en lektion som flyttats** (`moved`, med en notis om salen också är en annan). En lektion som står där den stod men har
  en annan lärare, sal, vecka, klass, elever, ett annat lås eller andra undantag (Lägg ändå) är **ändrad** (`changed`, med vad: "lärare: K. Ek → N. Berg"; lås och undantag skriver en återställning också, så
  de är med). Det som blir kvar är tillagt eller borttaget. Två identiska lektioner räknas som två, så en av dem borta är en borttagen. Parningen ger så många par som lektionerna tillåter (per ämne och klass,
  med en förlängande väg när en lektions partner är tagen), och föredrar samma lektion på samma plats, sedan samma lektion på annan plats, sedan samma plats med något annat ändrat. Ordningen är fast:
  samma lektioner parar ihop sig i ordning, och en lektion hamnar i en rad. En lektion som både flyttats och fått en annan lärare är en borttagen och en tillagd: ingenting säger att det är samma lektion.
- **Hela listan, per klass.** Varje klass som har något har en rubrik med sina tal ("7A · 1 flyttad, 2 tillagda") och alla sina rader i ordningen flyttade, ändrade, tillagda, borttagna.
  Listan avkortades förut vid åtta rader. Tecknet före raden (↔ ~ + −) är för ögat och ordet före det (Flyttad, Ändrad, Tillagd, Borttagen) för örat.
- **Två versioner mot varandra.** Jämför-knappen jämför versionen med schemat på skärmen, och listan "Jämför med" byter motparten till en annan version. Båda läses med
  `GET /api/v1/schedule-versions/:id` (ingen ny läsväg i gatewayen: en version är en blob och jämförelsen görs i webben). **Två versioner jämförs alltid äldst mot nyast**
  (g518 L-6), vilken som än trycktes: den äldre är där det börjar och den nyare där det slutar, så rubriken ("Skillnader mellan A och B") nämner den äldre först och en
  "tillagd" är alltid något som lagts till sedan dess. Mot schemat på skärmen går det åt andra hållet: versionen är där det börjar.
- **Döp om.** `PATCH /api/v1/schedule-versions/:id` med `{ name }` (1 till 120 tecken, trimmat). Bara namnet kan ändras: en version är en ögonblicksbild. En annan skolas version är 404 (RLS),
  ett namn som inte syns 400: blanksteg, nollbreddstecken (U+200B, U+200D, U+FEFF) och andra formattecken (Unicode Cf) räknas inte som ett namn (`requireVersionName`, g518 L-7; samma regel när
  en version sparas, i DTO:erna och i tjänsterna, och webben håller knappen stängd för ett sådant namn). Ligger i `ScheduleVersionNamesService` och rör inte `ScheduleVersionsService`. Kräver samma område som att spara en version (SCHEMALAGGNING).
- **Ta bort frågar först** (g518 L-8): ett klick på papperskorgen öppnar frågan "Ta bort ”namnet”?", och först ett ja tar bort versionen. Ett fel säger sig som varje annat fel, i stället för att
  bli en avvisning ingen tar hand om.
- **Säkerhetsversionen heter på svenska**: `Före återställning av "namnet"`, som varje annat namn systemet ger en version ("Före byte", "Före salsoptimering", "Publicering …"). Namnet är data i
  databasen och översätts inte där; Versioner läser formen tillbaka (`web/lib/version-name.ts`) och säger den på läsarens språk (`Before restore of “namnet”`). Ett annat namn visas som det skrevs.
- **Frågan före en återställning.** Återställ öppnar en fråga som säger att hela grundschemat ersätts, att det nuvarande schemat sparas som en version först, och vad som ändras
  jämfört med schemat på skärmen ("1 flyttad, 3 tillagda") eller att versionen är identisk med det. Ingenting ersätts före ett ja. Efter ett ja frågar dialogen själv det en ändring i Direkt som når
  familjer frågar (`useDirectReachAsk`, en gång per skola: ett nej är inget fel och inget görs), och när gatewayen vägrar för att återställningen tar lektioner någon har arbetat med
  (`409 RESTORE_LOSES_HAND_WORK`, avsnittet "Återställning i Direkt" längre ned) visar den talen och skickar återställningen igen med antalet (`confirmHandChanged`) först efter "Återställ ändå".
  Toasten efteråt säger hur många publicerade lektioner som flyttades och togs bort (`calendar`).
- **Hålls av** `web/lib/version-diff.test.ts`, `components/schedule/versions-dialog.diff.test.tsx` och sidprovet "comparing a version with the timetable", `src/calendar/schedule-version-names.service.spec.ts`,
  `test/schedule-version-rename.e2e-spec.ts` och `scripts/test/probe-versioner.ts` (mot riktig Postgres under RLS: en annan skolas version döps inte om).

## Lägg det som går (E7a)

Påfyllning i gatewayen för brickorna i Att lägga: de markerade brickorna, en klass, en årskurs eller skolan. Den bevisar ingenting och säger det: svaret är ett förslag, aldrig "går inte".
`POST /api/v1/board-fill/propose` (`{ academicYearId, scope, … }`) läser och skriver ingenting. `scope` är `BRICKS` (`bricks`: postId, teacherId, minutes och brickans `nth` ur bricklådan),
`CLASS` (`studentGroupId`), `GRADE` (`gradeLevel`, årskursen i läsårets egen numrering) eller `SCHOOL`. Båda dörrarna är schemaläggarens, som domaren och Möjliga tider.
Ett förslag rymmer högst 80 brickor som går att lägga (Ta ins gräns: `FILL_MAX_BRICKS`, se *Ta ins tid* nedan): frågar man om fler är svaret `400 BOARD_FILL_TOO_MANY` med `asked` och `max` som platta `params`, och sidan ber om en årskurs eller en klass i taget.

- **Hur.** Brickorna läggs en i taget, den med **färst lediga starter först** (räknad om efter varje läggning, men bara för de brickor en lagd lektion kan ha tagit en start från: samma lärare,
  en grupp som delar en elev med klassen, ett fåtal salar). Var och en läggs på en start ur de lägst kostade (samma kostnad som Möjliga tider rangordnar med: elevernas och lärarnas håltimmar, ämnets
  fördelning, lärarens dag och skolans önskemål) som **tar minst ifrån de andra**: av de tolv lägsta startarna den som lämnar flest andra brickor med en start kvar, och därefter den lägsta kostnaden.
  Salen är den minsta som generatorns regel tillåter (`roomAllowed`) och ingen håller just då; har skolan ingen sådan sal läggs brickan "Utan sal". Starterna är de punkter där något i skolan börjar
  eller slutar (en lektion, en måltid, en stängd timme, ramen) och där en lektion av brickans längd skulle sluta vid en sådan. Beskärningen är `probeAt` (E3), och **domaren har sista ordet** om varje start
  (`judgeLessons`, med de lektioner förslaget redan lagt stående): en start domaren nekar läggs inte. Ett förslag föreslår aldrig en tid som kräver ett undantag, ger inget, och flyttar ingenting som ligger om inte schemaläggaren har valt det
  (`mayMove`, nedan): `moved` är tom utan valet. En bricka som är en lektion på bricklådan döms som den lektion den är (dess andra klasser, namngivna elever och veckor),
  så som Ta in skriver den; och en lärare vars tjänst bär en gräns (dagar, sammanhängande undervisning) läses som den läses i Möjliga tider och loggas som läsning av tjänsten (`EMPLOYMENT`).
- **Svaret.** `placed` (per bricka: dag, tid, sal eller "Utan sal", hur många starter som var lediga och vilken av dem, bäst först, den lades på, kostnaden), `left` (per bricka varför den inte lades:
  `NO_FREE_START` ingen start är ledig för den med det som ligger (läraren, klassen eller brädet håller varje start), `NO_ROOM` tid finns men ingen sal: en start är ledig för läraren och klassen, och vid varje sådan är de salar generatorn tar för brickan (platserna, typen, årskurserna och skolans LOCK-regler för salar: en bricka av ett ämne som skolan låst till tre salar får aldrig en fjärde) upptagna eller stängda (det är salen som tagit slut, så en sal som frigörs är det som får den lagd), `JUDGE` domaren nekade de starter den prövade (**två vändor**, g517 L-3 och g536 M-1: i den första prövas varje bricka på sina sex bästa starter, med samma ordning och samma tid som förut, så att det som läggs inte beror på den andra; när varje bricka har prövats får de som blev `JUDGE` en andra vända med den tid som är kvar, i den ordning de prövades: de starter som är lediga i schemat som det nu står (det första vändan lade står), rangordnade efter kostnaden, som domaren inte redan fått frågan om, upp till 24 frågor i allt, så länge förslagets tid inte är slut och utan att något som redan lagts flyttas. De räknas om och tas inte ur första vändans rangordning: den gjordes i en vecka med mindre i, och i en mätning nekade domaren de flesta av dem, eftersom det som lagts sedan stod på dem (88 lagda där en omräkning gav 126). Förslaget kan därför aldrig lägga färre än det gjorde med sex försök, och de tre brickor av 458 som behövde en sjunde start (g517) kommer med när det finns tid. Först körde de extra starterna i den första vändan och tog tiden från brickor som skulle ha lagts: 44 lagda där det med sex försök blev 63, mätt av g536; en anropare utan `budgetMs` har ingen andra vända, `judgeTries` är då det högsta, L-5), `TIME` tiden tog slut innan den påbörjades, eller i mitten av andra vändan (en bricka som prövats på fler starter än de sex när tiden tog slut är `TIME` och förslaget `truncated`, g536 L-4, och svaret säger `tried: true` om den, så att sidan inte påstår att den "hann inte prövas": den prövades på flera tider som domaren nekade och har en mening för sig, g536 L-6; en vars andra vända inte hann börjas är fortfarande `JUDGE`, som den första vändan lämnade den. **Tålamod** (g536 L-9): andra vändan ger upp när åtta brickor i rad har frågats om allt de kunde frågas om och domaren släppt igenom ingen (`secondRoundPatience`), så att en skola med brickor domaren aldrig släpper igenom inte får hela tiden i varje förslag och alltid `truncated`; en lagd bricka börjar om räkningen, och en bricka som inte hade något kvar att fråga om räknas inte. **`rank`** för en bricka lagd i andra vändan är dess plats bland de starter som är lediga i schemat som det då står, rangordnade på nytt, och inte sex plus antalet frågor, g536 L-8), `LOCK_NO_ROOM` skolans LOCK-regel för ämnet och årskurserna nämner inga salar som finns eller som passar klassen (dialogen säger vilket ämne och att regeln rättas under Låsta salar på Tillgänglighet, g530 L-6; rätta regeln: motorn nekar hela körningen för en sådan lektion, och brickan läggs inte "Utan sal"), `BLOCK` ett block läggs med blocket,
  `NO_TEACHER` ingen lärare), `asked`, `truncated`, `answeredBy: "FILL"` och en `basis`. Tiden är 20 sekunder (beslut 8); därefter lämnas de som inte påbörjats med `TIME` och förslaget gäller det som hann.
- **Får flytta** (E7a PR 2, `src/board-fill/fill-move.ts`). `propose` tar `mayMove: { max }` (1 till 30, `FILL_MAX_MOVED`): ett val som är **av** om det inte nämns, och med det får förslaget flytta lektioner som ligger, högst `max` i allt (taket räknas över hela förslaget, inte per bricka; högst tre för en bricka). Det sker när planeraren (`planFill`, båda vändorna) är klar: de brickor som blev över av `NO_FREE_START`, `NO_ROOM` eller `JUDGE`, i den ordning de lämnades och med den tid förslaget har kvar (`BLOCK`, `NO_TEACHER`, `LOCK_NO_ROOM` och `TIME` rörs inte), frågas av E5a:s Gör plats (`searchMakeRoom`, anropad och inte ändrad) vad som behöver flyttas för att brickan ska stå på en tid där **en enda** lektion som får flyttas håller platsen (E3:s `IN_THE_WAY`, `probeAt`, de som kostar brickan minst först, högst sex tider per bricka). Reglerna, och varför var och en är en linje och inte en gräns:
  - En lektion som generationen behåller flyttas aldrig: en låst, en Generera skrivit ur en förläggning, en med undantag (sökningen håller dem som väggar, och Ta in nekar en flytt av en: `409 BOARD_FILL_STALE`, vem som än namnger den).
  - **En nivå** (`depth: 1`): lektionen som står i vägen går till en ledig plats, aldrig till en plats en annan lektion som flyttas håller. Gör plats går tre nivåer och en person kan använda det för hand; fyllningen skriver flyttarna en lektion i taget genom handredigeringens egen skrivning (`updateIn`), och en kedja (A landar där D stod) kan inte skrivas i någon ordning. `orderable` håller det för varje uppsättning, också när sökningen skulle ge fler än en flyttad lektion.
  - Bara lektioner som står ensamma (ett block, halvor av en klass och en ersättande grupp följer med varandra i Gör plats, och en handredigering av en av dem bryter blocket): en uppsättning med en sådan lämnas ute.
  - Brickans sal är den bästa generatorns regel tillåter; Gör plats kan ge den en annan om den är upptagen (annan ledig sal, `otherRooms`). Domaren frågas om uppsättningen, brickan och flyttarna, som EN flytt (`judgeLessons`), i världen med det förslaget redan lagt och flyttat stående (`FillReads.relocate`).
  - Det som läggs så är en bricka som alla andra i `placed`, med `moves` (hur många lektioner som flyttades för den) och `rank: 1`; flyttarna står i `moved` (`FillMoved`: lektionens id, ämne, klass, lärare, vilken bricka, från och till med sal). Världen nästa bricka frågas i har flyttarna och brickan.
  - Tiden: förslagets egna 20 sekunder, runt en gång. Brickor som flyttvändan inte hann till blir `TIME`. Lärarna vars lektioner flyttas läses som läsning av tjänsten (`EMPLOYMENT`) som brickornas.
  - **Ta in** får `moves` per bricka (högst tre; högst 30 i allt, `400` annars, och en lektion två gånger är `400`): flyttarna skrivs före brickan, i samma transaktion och under samma version, genom `MasterLessonsService.updateIn` (domaren, loggen, låset vid flytt, kalendern följer med, besked till familjerna i Direkt och P5:s fråga, som för en flytt för hand) till platsen förslaget fann. Svaret har `moved`: lektionernas id. Ångra är samma återställning av versionen före, och tar flyttarna tillbaka med det som lades.
  - Webben: en ruta *Får lektioner som redan ligger flyttas?* (av från början) med ett tak i en egen sifferruta (förval fem, `FILL_MAY_MOVE_DEFAULT`; ett heltal 1–30, resten blir förvalet), svaret säger "Lade 1 av 3. Flyttade 1 lektion som låg för att få plats." i stället för "Ingenting annat flyttades.", listar flyttarna (`Visa de N flyttade`), säger att det som blev över prövades också med en flytt av högst N, eller att taket är nått, och lagret på brädet ritar varje flyttad lektion där den hamnar, med en annan ram. Toasten efter Ta in och efter Ångra säger hur många som flyttades.
- **Följd-PR C (E7a, g535, g546, g554).** (1) *Ta in* berättar **en gång per person**: varje flytt och varje bricka går genom `updateIn`/`writeBrick` med samma `told`-lista, och `tellOnce` skriver ett `SCHEDULE_CHANGED` per person efter sista skrivningen (en elev i båda klasserna fick två, en Ta in med tjugo flyttar fyrtio; svaret har `told`, antalet personer). (2) Toasten säger **att lektionerna låstes** ("Lade och låste 3 lektioner. Nästa Generera lägger inte om dem."), som Lägg säger "Lagd och låst", eftersom `writeBrick` och flytten skriver `isLocked: true`; `web/lib/board-fill.contract.test.ts` läser både meddelandena och de raderna. (3) **Vaktlinjerna i flyttvändan** (högst tre lektioner per bricka, taket som `maxUnits`, "en lektion och inte en enhet", `orderable`) kan inte bita på det Gör plats svarar i dag (IN_THE_WAY är exakt en lektion och sökningen går en nivå: `moved` är lika lång som `placed`), och de står kvar som linjer som håller, inte som gränser som nås; `fill-move.guards.spec.ts` ger flyttvändan uppsättningar sökningen inte ger och håller varje linje med en mutant. (4) En `moves` som namnger en lektion i ett **parallellt block** delade blocket tyst (handredigeringens BLOCK_SPLIT-varning lästes inte av Ta in); den är nu `409 BOARD_FILL_STALE` och inget skrivs, versionen inte heller (probens (fp-t) mot riktig databas föll före). Samma sak för en lektion i **en halva av en klass** eller **en grupp som ersätter ett ämne**: de står bredvid en annan grupps lektion på samma tid (en enhet om fler än en), och flyttvändan lämnar dem ute, så en `moves` som namnger en är inte förslagets och är `409 BOARD_FILL_STALE` utan skrivning (probens (fp-u), som föll före). Handredigeringen är oförändrad. (5) Fältet för taket visar det tal som skickades.
- **Tålamod, mätt (g546 L-3 och L-5).** `scripts/bench/fill-patience.ts` mot en riktig Postgres, 126 brickor på högstadiet (sex klasser). Domaren är den riktiga med en tillagd vägran: en andel (0,3, 0,5 och 0,7) av lärarna, posterna eller klasserna är *hopplösa* och alla deras brickor nekas, och för alla andra brickor nekas de sex första startarna och den sjunde släpps igenom. Tre salt, nio blandningar per slag, budgeten 120 s så att tiden inte styr (en körning där den gjorde det, vid last 17, kapades i första vändan och kastades). Lasten var 8 till 17 (`uptime`, en delad Mac): tiderna är därför relativa, och de tal som räknas är de lagda brickorna och frågorna till domaren, som lasten inte rör. Summerat över de nio:

  | de hopplösa är | åtta i rad (som det var) | inget tålamod | åtta i rad och två per lärare |
  |---|---|---|---|
  | lärare | 456 lagda, 10 491 frågor | 551, 16 218 | **486**, 9 907 (−6 % frågor) |
  | poster | 417, 9 427 | 555, 16 153 | **473**, 10 131 (+7 %) |
  | klasser | 426, 8 226 | 546, 16 374 | **495**, 9 555 (+16 %) |

  Åtta i rad kostar 17 till 25 % av vad inget tålamod lägger, eftersom åtta hopplösa i rad står före de brickor som går i ordningen (färst starter först). Ett tålamod per lärare (`secondRoundTeacherPatience`: efter så många brickor i rad av läraren, med samma medlärare om brickan har en, som prövats på allt och inte släppts igenom frågas inte om deras övriga, och en lagd bricka börjar om räkningen; en bricka utan lärare har ingen att ge upp på) på två lade lika många eller fler i alla nio blandningarna av lärare, och högst en respektive två färre i tre körningar av vardera posterna och klasserna, och tog mellan −6 % och +16 % frågor mot åtta, där inget tålamod tar 55 till 99 % fler. Den byggdes därför, och **förvalet är tre** sedan g567: i de nio blandningarna är allt en lärare har hopplöst, men i 800 slumpade skolor med sju slags domare lade två per lärare färre brickor än åtta i rad i 184 skolor (1 739 brickor), två per lärare och medlärare i 108 (519) och **tre per lärare och medlärare i 31 (78)**, med 2,5 % fler lagda i allt på 1,5 % fler frågor. En vägran som kan vara medlärarens räknas alltså inte mot lärarens andra brickor. Att ta brickorna **en lärare i tur** i stället (`BY_TEACHER`, en flagga som togs bort igen) lade 482 mot åtta:s 456 men var sämre än åtta i tre av nio blandningar (39 mot 44, 37 mot 42, 31 mot 33) och ovanpå två per lärare 482 mot 486: den byggdes inte. **Flyttvändan** (L-5) fick inget tålamod: `fill-move-time` (mätskriptet och rådata ligger i sessionens anteckningar, inte i repot) med 100 brickor utan väg och 6 med en, tre salt, 0 och 10 ms per sats: åtta eller fyra brickor i rad lämnade 5 eller 6 av de 6 brickor som har en väg *onådda* (de står bland de andra och inte först), och två per lärare nådde alla sex men sparade i median 14 % av tiden där de hopplösa lärarna är stängda hela veckan (−41 % till +12 % över fem körningar, last 13 till 16) och i median 6 % (−16 % till +6 %, 0 till 2 brickor färre) i g546:s egen form där lärarna är öppna måndag och tisdag 08:00-10:00: inom lastens brus. Det som begränsar flyttvändan är förslagets egen tid, som förut: de brickor den inte hinner till är `TIME`.
- **Ta in.** `POST /api/v1/board-fill/apply` (`{ academicYearId, basis, items: [{ key, dayOfWeek, startTime, roomId }], versionName? }`) är den enda skrivningen. En transaktion: läget och årets lås (**exklusivt**, som Generera och en återställning tar det: en Ta in i taget; en andra som kommer medan den första skriver får `409 SCHEDULE_BUSY` efter 5 s, och när den kommer in efter den första är dess `basis` gammal), posternas lås i id-ordning,
  `basis` jämförd med läget nu (`409 BOARD_FILL_STALE` och ingenting skrivs om en lektion eller post ändrats sedan förslaget lästes), en **version före** ("Före påfyllning"), och sedan varje lektion genom bricklådans
  egen skrivning (`BoardTrayService.writeBrick`, samma som en läggning för hand): domaren dömer den igen mot det som nu ligger i databasen, en sal generatorn inte tar nekas (`BOARD_ROOM_NOT_ALLOWED`, med skolans LOCK-regler för salar lästa en gång för hela Ta in), lektionen
  görs låst och handgjord, loggas och säges som en handredigering. En lektion på bricklådan som läggs tillbaka frågar P5:s fråga i läget Direkt (`409 DIRECT_REACH_UNANSWERED`, och allt rullas tillbaka, versionen med).
  Svaret har versionen och, per bricka, lektionens id och om den skapades. Transaktionen får `10 s + 1,4 s` för varje skrivning (en bricka eller en flyttad lektion), högst 120 s (`FILL_APPLY_CEILING_MS`): en begäran som inte skickar något stängs av plattformens kant efter 300 s (DEPLOYMENT.md §5.3),
  och en transaktion som fick löpa längre skulle committa lektionerna åt en klient som fått 502. Går tiden ut rullas transaktionen tillbaka med sin version och Ta in svarar `409 BOARD_FILL_TIMED_OUT` (ingenting skrevs; `params` har `lessons` och `seconds`), och inte en anonym 500: varje lektion är ett fyrtiotal uttalanden, så vad som hinns beror på hur långt databasen ligger, och färre åt gången hinns. **Ta ins tid** (mätt med `scripts/bench/ta-in-satser.ts`, högstadiet med sex klasser, last 20 till 60): en skrivning kostar 39,0 uttalanden och 24 fasta utanför lunchfönstret, 41,1 och 59 med lunchregeln över hela dagen (varje landning frågar rasten, men läsningarna delas av förslagets läsningar, så en lektion kostar bara två uttalanden mer), 37,1 och 20 med flyttade lektioner och 38,9 och 51 med båda; gatewayens egen tid är 0,05 till 0,14 s för varje skrivning (flyttarna läser mest). Med databasen på samma dator tog 600 lektioner 28 s. Med produktionens databas, som API:ets egen logg läste av till 17 ms ett uttalande (#569, median 17,2, p90 17,5) och med 20 ms som det varje gräns ska hålla vid, är en skrivning 0,8 till 0,9 s för en lektion som görs, men 44 till 45 uttalanden när en lektion läggs tillbaka från bricklådan och 47 till 53 när skolan publicerar i Direkt (de publicerade raderna flyttas med lektionen), fyra till om huvudmannen har en skola till: 1,1 till 1,3 s med datorernas egen tid. En sekund per skrivning (som denna tid var i #577) tog slut vid 52 sådana skrivningar. Därför `10 s + 1,4 s` per skrivning, och därför högst `FILL_MAX_WRITES` = 80 skrivningar, brickor och flyttade lektioner **tillsammans** (`FILL_MAX_BRICKS` = 80 brickor och högst `FILL_MAX_MOVED` = 30 flyttade, men aldrig fler än 80 skrivningar: förslagets flyttrunda stannar där de två skulle passera, `maxWrites` i `fill-move.ts`, och Ta in nekar fler med `400 BOARD_FILL_TOO_MANY`), som vid 20 ms tar cirka 108 s i det dyraste fallet (spec: `board-fill.service.spec.ts`, "the time a Ta in is given", och probens (fp-w), som mäter satserna för lektioner som läggs tillbaka i Direkt). Dialogen säger gränsen under valen och för det val som ligger över den; vill man fylla fler tar man en klass eller en årskurs i taget. **Personalrummet får veta en gång**, när transaktionen har committat, med alla
  lektioners id (är de fler än 200 nämner händelsen inga och klienterna läser året): `MasterLessonsService.announce` samlar en transaktions lektioner, så att 130 lektioner inte blir 130 händelser som var och en
  ger varje öppen tidtabell en läsning. En Ta in som nekas säger ingenting.
- **Webben.** Knappen *Lägg det som går* sitter i brädets verktygsrad bredvid Att lägga (`components/schedule/fill-head.tsx`, med i lektionsdialogernas bit) och dialogen hämtas först när den trycks
  (`fill-dialog.tsx`). Dialogen frågar efter en klass, en årskurs eller hela skolan (med det som är kvar i Att lägga för var och en), föreslår, och säger "Lade 31 av 36. Ingenting annat flyttades.", varför
  de andra inte lades och att påfyllningen inte bevisar något. Förslaget ritas som streckade rutor på brädet (`fill-layer.tsx`, en egen lat fil som grindens `behind` hämtar när ett förslag visas; dialogen
  är inte modal och täcker inte brädet). *Ta in i schemat* skriver det och sparar en version före; i Direkt frågar sidan P5:s fråga först. *Kasta* och stängning lämnar schemat orört, men medan *Ta in* pågår
  står dialogen kvar (Escape och krysset gör ingenting): en skrivning som är på väg tas inte tillbaka av att fönstret stängs. Ett förslag hör till sitt läsår och släpps när brädet byter läsår. I vyerna per klass,
  lärare och sal ritar varje bräda bara de brickor som är dess egna, och brickor på samma tid ritas bredvid varandra. Får *Ta in* inget svar (nätet bröt, eller kanten gav 502 eller 504 över en transaktion som går vidare)
  säger dialogen att det inte är säkert att förslaget togs in, läser om brädet och släpper förslaget, i stället för att be om ett nytt försök som mötte sitt eget första försök som 409 "inget skrevs". En orsak till
  att en bricka blev över som sidan inte har ord för räknas ändå (`OTHER`), och `web/lib/board-fill.contract.test.ts` håller listan till gatewayens. Tog tiden slut (`TIME`) och något lades är vägen vidare att ta in det
  som lades och föreslå igen: ett förslag som inte tas in kastas, och nästa börjar om från första brickan. Efter *Ta in* släpper sidan sina ångra-steg, som efter ett byte. Versionen som sparas före heter efter det som
  frågades ("Före påfyllning: 7A", "…: årskurs 7", "…: hela skolan"; webben skickar `versionName`, **alltid på svenska** som varje namn systemet ger, och Versioner säger det på läsarens språk: `versionLabel` läser formen tillbaka, också den engelska webben skrev ett tag, g529 L-10), och toasten som säger att något lades har en **Ångra** i femton sekunder: den återställer den versionen. Det är hela
  grundschemat som versionen hade det, så en kollegas ändring efter *Ta in* går med (toasten säger det; en återställning sparar en version av sitt eget först, och det finns inget steg-för-steg-tillbaka förrän E5b:s
  "en ändring av N lektioner är en transaktion med ångra"); en återställning som möter en körning som skriver om året säger det (`SCHEDULE_BUSY`) och ändrar inget. Toasten efter en Ångra säger vad Ta in lade och
  Ångra tog tillbaka ("Tog tillbaka 2 lektioner som påfyllningen lade"), inte versionens storlek (g529 L-8: "120 lektioner" var hela årets). **Ångra frågar det en återställning i Direkt frågar**, som Ta in gjorde
  (g527, till #529): skolans fråga går genom sidans `guard`, samma som `take`, och när återställningen skulle ta publicerade lektioner någon arbetat med (409 `RESTORE_LOSES_HAND_WORK`, E9) visas siffrorna och
  återställningen går om med antalet gatewayen nämnde, om läsaren går med på dem (`useHandWorkAsk`, som huvudet bakom knappen äger, eftersom dialogen är borta när toasten trycks). Ett nej ger "Inget återställdes" och
  versionen ligger kvar i Versioner. Under tiden återställningen pågår (sekunder, upp till en halv minut i ett stort Direkt-år) har sidan en statusrad (`toast.loading`), uppe bara medan återställningen körs och inte medan en fråga ställs, som Versioner har sedan #531 (g529 L-9). Den sätts upp först när återställningen pågått en halv sekund (`STATUS_LINE_AFTER_MS`; en återställning som svarar direkt, i Utkast eller för ett år utan publicerade lektioner, blinkade förbi den) och säger "i en skola med många publicerade lektioner" bara när sidan vet att skolan publicerar i Direkt med en publikation som gäller **för dialogens år** (`DirectReach` ur cachen: `mode`, `period` och `academicYearId` mot dialogens `yearId`: frågan läses för ett år, och dialogen kan stå på ett annat), annars bara att den arbetar (g536 L-2 och L-7). Toasten efter säger vad återställningen gjorde med kalendern, i den ordningen Versioner säger det: hur många publicerade lektioner som flyttades (`calendar.moved`: en Ångra efter en Ta in som lade tillbaka parkerade lektioner flyttar raderna tillbaka och tar inga), hur många som togs bort och hur många personer den gav besked om (`calendar.told`, g530 L-5, g536 L-1). Lagret på brädet hämtas med `useLazyModule` och inte med
  `lazy()`: en flik som stått över en deploy och inte får sin chunk ritar ingenting i stället för att ta ned sidan, och dialogen säger det (`fillPreview.failToDraw`) i stället för att säga att förslaget är ritat. Markerade brickor har ingen knapp i webben än (bricklådan kan inte markera; gatewayens `BRICKS` finns).
- **Hålls av** `src/board-fill/fill-plan.spec.ts` (ordningen avgör: ett fall där den först-lagda tar den enda starten en annan har; ingen lagd bricka krockar, ligger utanför ramen eller i en måltid; domaren frågas i kostnadsordning;
  tiden; salen; starterna), `board-fill.service.spec.ts` (vad som läses och skrivs, ordningen på lås och version, `basis`), `fill-reads.spec.ts`, `test/board-fill.e2e-spec.ts` (dörrarna och valideringen, och en administratör av varje profil som skriver schemat genom dörren och ut igen: svarens form, `BOARD_FILL_TOO_MANY` och `DIRECT_REACH_UNANSWERED` med sina platta `params`; expeditionen, som inte skriver Schemaläggning, nekas),
  `fill-move.spec.ts` (flyttvändan: en lektion i vägen flyttas, en låst aldrig, taket, världen nästa bricka frågas i, tiden, en kedja, `orderable`), `scripts/test/probe-lagg-det-som-gar.ts` (mot riktig Postgres, i CI: förslaget skriver ingenting, varje lagd lektion godkänns av domaren, Ta in skriver exakt förslaget efter en version och rör inget som låg (utom det som flyttats med flit, (fp-s)),
  ett ändrat schema nekas, scopen, Direkt, `NO_ROOM`, personalrummets enda besked och uttalandemängden för förslaget och Ta in, som en rad till i en väg ändrar) och, för provet på korpusens veckor, `scripts/bench/fill-corpus.ts`.

## Tier 3

- **Minimal-disruption re-optimization** — the gateway sends the current unlocked placements as `previousLessons`; the solver is rewarded (weight `disruption`) for keeping lessons on those slots and warm-started with them as hints. Mid-term re-runs now change as little as possible.
- **Room-type eligibility** — `Subjects.requiredRoomType` (set in the Subjects page); the solver only places such subjects in matching rooms (hard constraint + INFEASIBLE explanation).
- **Richer objectives** — PREFERRED_FREE/BUSY now also apply to rooms and student groups; a `spread` objective penalizes same-subject lessons stacked on one weekday.
- **Optimization profile UI** — sliders on the Generate page (stability / spread / preferred-free / preferred-busy), saved for the school (`OptimizationProfiles`, DEPLOYMENT §43), sent per run, all engine-side defaults env-overridable (`WEIGHT_DISRUPTION`, `WEIGHT_SPREAD`).
- **Durable job store** — `OptimizationJobs` table replaces the in-memory queue: the row outlives the API process, and powers the run-history list on the Generate page (`GET /api/v1/optimization/jobs?academicYearId=…`). A run is a queue entry: a lease the process renews while it works, at most one active run per school year (a second start is 409 `GENERATE_ALREADY_RUNNING`), and a sweep that ends a run whose process went away as `ENGINE_RUN_ABANDONED` — see docs/DEPLOYMENT.md §27.
- **Version diff** — compare any snapshot against the live timetable, or against another snapshot, before restoring (`GET /api/v1/schedule-versions/:id`); see *Versionerna (E9)* for what the comparison says.
- **iCal export & print** — download the filtered timetable as weekly-recurring `.ics` events, or print the current view.
- **Keyboard editing** — focus a lesson: arrow keys move it (±15 min / ±1 day, validated like drags), Enter opens the editor, Shift+Enter toggles selection.

## Tier 4 (final batch)

- **Realtime collaborative editing** — the socket.io gateway now tracks presence per school (`timetable:presence` → `timetable_presence` roster) and broadcasts `master_timetable_updated` on every create/update/delete. A change of a few lessons (a create, an update, a removal, a block's move or lock) says which in `lessonIds` (opaque ids, at most 200, said once the transaction has committed); any other change, and a client from before the field, reads the year again. The timetable page shows who's online, badges lessons a collaborator has open (soft edit-lock with an overwrite warning), and refetches live when anyone changes the schedule. Web client: `web/lib/use-timetable-realtime.ts` (new dep `socket.io-client`).
- **Co-teaching in generation** — `TeachingRequirements.coTeacherId` (set in the Requirements grid). The solver schedules both teachers together (no-overlap, availability and preferences apply to both), the master lesson carries `coTeacherId`, publishing creates a LEAD + ASSISTANT assignment pair, and both server- and client-side conflict validation include the co-teacher.
- **School rules in the solver** — guaranteed lunch break per class (window + minutes, hard constraint) and max lessons/day per class, configurable on the Generate page; teacher-gap minimization as a weighted objective ("compact teacher days" slider).
- **Date-specific constraints in the solver** — one-off dated UNAVAILABLE/PREFERRED constraints now act as soft weekday signals during generation (weight `WEIGHT_DATE_UNAVAILABLE`), while publishing continues to enforce dated absences exactly.
- **PDF export** — `web/lib/pdf.ts` renders the filtered timetable as a day-sectioned PDF (new deps `jspdf`, `jspdf-autotable`), alongside the existing iCal export and print.
- **Open-slot finder** — in the Add-lesson dialog: pick a subject and class (plus optional additional classes that must also be free, e.g. for joint activities — a student's availability is their class's), then "Search open slots". The finder scans the week for slots where every chosen class is free (lessons incl. co-teachers + weekly UNAVAILABLE constraints) and pairs each slot with the class's **assigned subject teacher** from the requirements matrix; when no assigned teacher is free in a slot, it offers a **fallback teacher** who teaches the subject and is free (marked "fallback"). Assigned-teacher matches always rank first; clicking a match fills day, time, and teacher into the form. Logic in `findOpenSlots` (`web/lib/placement-search.ts`), which the timetable fetches with the lesson dialogs.

## Swaps and chains (Byten och flyttar, G1)

`POST /api/v1/swaps/suggest` answers, for one picked lesson, the **swaps**
(two units exchange slots) and **chains of three** (A to B's slot, B to C's, C
to A's) that hold every hard rule, each with the parallel lessons that go along
and what it costs in the soft ones. `POST /api/v1/swaps/apply` writes a
proposal. Code in `src/swaps/`, dialog in `web/components/schedule/swap-dialog.tsx`
(button "Föreslå byten" in Justera lektion).

**On the board (E5a, webben).** Two more doors to the same code, in the grundschema's board and not in Justera lektion. *Byt plats*: with exactly
two lessons marked (Shift+click), the button in the selection's bar asks `POST /api/v1/swaps/pair` and lists the swap with its price, or the
judge's reasons by lesson (`SwapPairDialog`). *Byt* and *Gör plats*: a lesson put down on a taken time (a drag, or Enter on the marker) is refused
as before, and the dialog of the nearest free times now also offers the swap with the one lesson that stands there and what makes room
(`POST /api/v1/swaps/suggest` with `makeRoom`; `SuggestPlacementsDialog`, `SwapProposals`). Both lists are in a dialog that is not modal, so the
board stays in reach, and the proposal in view is drawn on it (`web/lib/swap-store.ts`, `swap-behind.tsx`, `swap-layer.tsx`: the grid's `behind`
slot, the only code of it in the route's first load): an outline where each lesson goes and a dotted one where it leaves, with the lesson's
name and where it is going in words. *Tillämpa* sends `POST /api/v1/swaps/apply` with the picked lesson, and for a swap of two marked lessons
the other one as `alsoPicked` (a person's own choice, which may be locked); *Ångra* on the toast sends the same moves reversed. A lesson on the
tray, one written from a förläggning and a brick are not offered Byt and Gör plats here: the gateway answers for them (`lay`, `forBrick`),
the page lays them by the road a lesson is laid by, which is the next step.

- **One definition of the hard rules.** Every proposal offered has been judged by
  `MasterLessonsService.findConflicts` (teacher, room, class and shared pupils,
  weekly unavailability, pupil buffers, halves, replacing groups) as ONE move —
  the movers left out of where they stood and laid where they go, the way a
  block card is moved. On top of it the grid's own hard kinds: ramtider, the
  class's lunch sitting, weekly rules on whole årskurser, and the other schools'
  holds (a shared teacher's lessons elsewhere, a room lent out or borrowed,
  `other-school-holds.ts`). The search prunes with a *subset* of the clash rule
  (same teacher, room, class, weekly row), so the prune can lose a proposal, never
  admit one. `swaps.service.spec.ts` holds the search against a brute force that
  knows only "does anything overlap": it finds exactly the clash-free swaps and
  chains. `SwapReads` (a `ConflictReads`) answers the rule's day read from the
  year snapshot; a spec shows the same answers as the database read for every
  placement.
- **Why the API and not the engine.** The engine's rules are constraints of a
  model, not predicates; asking it means rebuilding the school's model per
  question with anonymised ids both ways. The write path's rules are functions.
  The engine, its contract and `/openapi.json` are untouched, so there is
  nothing to deploy beside the API and no per-school switch.
- **A unit moves whole.** A lesson and the lessons laid beside it at the same
  day, clock and weeks: the same parallel block (or a block on its times), the
  two halves of one class, a replacing group and the class lesson it replaces
  with a pupil in common. `apply` refuses a move set that parts one
  (`SWAP_SPLITS_PARALLEL`), moves a locked lesson that is not the picked one
  (`SWAP_LOCKED`), or names a lesson that no longer stands where the page saw it
  (`SWAP_STALE`). Slots must be of one length.
- **Soft costs** (counts, never words): pupils' idle minutes (the håltimmesrapport's
  number — `swap-gaps.spec.ts` replays all cases of
  `src/common/__fixtures__/pupil-gaps-cases.json`), teachers' idle minutes,
  ämnesfördelning breaches, teacher-day breaches (cap, days, stretch; the post's
  limits are HR data, so a count and a read recorded as EMPLOYMENT), and lessons
  moved. Travel between sites and the delade lektioner's shares are not measured.
- **Apply** is the template's write path: `enterGrundschemaWrite` (DRAFT or
  DIRECT), the edit's share of the regeneration lock, rows held `FOR NO KEY UPDATE`
  in id order, a safety version (`snapshotInTransaction`), a guarded
  `updateMany` per lesson, `propagateTemplateChange` to the published calendar, a
  `ScheduleChangeLogs` row per lesson, the `SCHEDULE_CHANGED` notice, realtime. The
  answer's `undo` is the same moves reversed; send them to the same route.
- **What it takes out of the calendar, said beforehand.** `propagateTemplateChange`
  removes (does not move) a published calendar lesson that a move would carry
  to a time that has begun, or off the template's weeks ("never into the past"),
  and its vikarie, lesson log and homework go with it (`ON DELETE CASCADE`).
  A swap always moves a lesson to an earlier weekday, so it can. Each proposal of
  `suggest` carries `removedCalendarLessons`: the count of those rows, computed
  from the rows `reconcilableLessons` selects by `wouldRemoveOnUpdate` — the
  same `standsAt` decision the write path makes, held to the same number by
  `swap-calendar.spec.ts` — and zero in a DRAFT layer, which leaves the calendar
  alone. `apply` answers `removedCalendarLessons` too. **Undo restores the
  master lessons and moves the followed calendar lessons back; it does not
  recreate removed ones** (nor their vikarie or log). Publishing again creates new
  rows at the old times. The dialog says so before Tillämpa and after Ångra.
- **A clock is 00:00 to 23:59.** The apply's clocks are `^([01]\d|2[0-3]):[0-5]\d$`
  and the minutes the clash rule judges are read from the *parsed* time
  (`clockMinutes`), the value that is written: `parseTimeString` wraps an hour
  past 23 into the next day, so `34:00` used to be judged at minute 2040 and
  stored as 10:00.

### Byt plats and Gör plats (E5a)

Two more questions of the same code, asked of a lesson the schemaläggare marked or dropped on a taken time. Nothing is written by either;
both are applied by `POST /api/v1/swaps/apply` as above.

- **Byt plats: `POST /api/v1/swaps/pair`.** Two lessons the schemaläggare marked each take the other's day and start and keep their own
  length, so an hour and three quarters swap when both fit where the other stood. Each lesson goes with the lessons laid beside it (its unit).
  The two are judged as ONE move (each is gone from where it stood when the other is asked of) by the judge of the hand edit
  (`src/calendar/lesson-judge.ts`), and the answer is `ok` with the swap as a proposal (kind `SWAP`, its price and what it takes out of the
  calendar) or the judge's reasons by lesson, each with its sentence. `immovable` says why there is nothing to judge: a lesson on the tray
  (`PARKED`) or written from a förläggning (`PLACED`), lessons that move as one (`SAME_UNIT`) or stand at one start (`SAME_PLACE`). A lesson the
  generation keeps may be swapped: it is the person's own hand, as a PATCH is, and the swap locks both, as every hand move does. `apply` is
  sent with `alsoPicked` naming the second lesson, which is what lets it be locked.
- **Gör plats: `POST /api/v1/swaps/suggest` with `makeRoom: { dayOfWeek, startTime, depth? }`.** The picked lesson (`lessonId`), or a lesson
  that is not one yet (`brick`, as the possible times take it), or a lesson on the tray (its own `lessonId`), is asked to stand at that time,
  and the answer is the sets of moves that make room for it: kind `MAKE_ROOM`, each lesson's `levels` (0 is the picked one, 1 what stood in its
  way, 2 what stood in the way of that, at most `depth`, three when left out), the price before and after, and for a brick or a lesson on the
  tray `lay`, where it is laid once the others have gone (it is not among `moves`). `makeRoom.blockers` names what stands at the time and
  `makeRoom.stuck` says why there is nothing to offer when that is known beforehand (`CLOSED` by a rule, `LOCKED_IN_THE_WAY`, `TOO_MANY`).
  The rules of a proposal, in `src/swaps/swap-make-room.ts`:
  - the picked unit lands at the time; every other unit that moves stood in the way of one that moves (nothing moves for no reason); nothing
    stands in the way at the end, and no two landings hold the same teacher, room or class;
  - **a lesson the generation keeps never moves** (a locked lesson, a lesson a förläggning wrote, and so one with an exemption, which is locked
    as long as it holds): where one stands in the way, the landing is not to be had. The picked lesson, when it carries an exemption, is
    answered `EXEMPT` and is moved by hand;
  - a displaced lesson lands at a start of the school's own grid (the clocks its lessons begin at), in a place that is empty or that another
    lesson of the set leaves; no proposal asks for an exemption, because the judge is asked without one;
  - `levels` are the smallest there are (breadth first), at most six units move in all, and each displaced unit is offered its eight
    landings that stand in the way of fewest others (`makeRoom.landingsCut` says when that cut was made), at most 1 200 sets are costed,
    and the judge has the same 1,5 s as the swap search. A school the size of the tests (hourly grid) is searched without a cut.
  - **Held to an exhaustive check.** `swap-make-room.spec.ts` tries every assignment of every subset of the unlocked units to every place of
    the grid and keeps the sets that leave the school with no double booking, move only what stood in the way (reached from the picked unit)
    and are no deeper than `depth`: the search gives exactly those, at depth 1, 2 and 3, for placed lessons and for bricks, with locked
    lessons in the school. `swap-context.spec.ts` holds the pair rule it asks (`SwapContext.landingsClash`) to the indexed one (`inTheWay`)
    for every pair of lessons in four kinds of school.
- **Annan ledig sal: a lesson that moves may take another room.** Asked for with `makeRoom.otherRooms: true`, and left out it is not offered: a
  page that does not know the field is answered as it always was, and is never offered a proposal it cannot send back (`room` is part of the move).
  A displaced lesson (and the picked one, and a brick) whose own room is held at
  the new time need not send the lesson that holds it away: when it is ONE lesson that stands in a room, and nothing CLOSES the stretch for it
  (a weekly row, the frame, a class's meal, a rule of the year or another school's hold on its teachers or classes shuts it whatever the room),
  it may take the best other room that fits (the generator's rule: the seats, the type the subject needs, the years, and the school's LOCK rules of rooms for the subject and the
  years; its own kind, the smallest big enough, its own building) and is free then (no lesson of the school stands in it, no weekly row shuts it, no other school holds it). A lesson that stands in the way for its teacher or its class is still in the way, named and moved as before: what the room saves is the lesson that holds the own room (g524 L-6). The move then carries
  `room: { from, to }`; `apply` writes the room with the day and the clock (the write is held to the room the page saw, so a lesson whose room
  has been changed since is `SWAP_STALE`), the published calendar follows the lesson into its room, the clash rule and the board's rules are
  asked in the room it is given, and the undo is the same moves reversed, the rooms too. The rule is `src/swaps/swap-rooms.ts`; the search
  takes it as a **second way to the same landing** (`world.otherRoom`) and not as a replacement, so a lesson whose room is held only by a lesson
  that leaves anyway (a swap of two lessons in one room) keeps its room; of two proposals of the same lessons at the same times in different
  rooms the one that changes fewest is the one offered; a room change costs a little in the order (`POSSIBLE_SCORE.ROOM_CHANGE`, as E3 weighs
  it), so it never beats a better time, only a tie. A block's lessons keep the rooms the school gave them. Not built, and said: a lesson that
  stays where it stands and changes room so that another may have its own, a room that a lesson leaves in the same proposal, more than one room
  tried for a landing. `swap-make-room.rooms.spec.ts` holds the search to an exhaustive check that tries every room way as well, and
  `swap-rooms.spec.ts` holds the rule to a plain reading of the school.
- **The staff room is told after the commit** (g465 L-3). `apply` announces the move through `PrismaService.onCommit`, with the ids of the
  lessons that moved, as `MasterLessonsService` announces a hand edit: told inside the transaction, the page read the year before the commit and
  found the lessons as they were, and a swap rolled back after the announcement had been announced all the same.
- **Laying a brick, in the same transaction (g514 L-7).** A swap that makes room for a brick is applied as the moves that vacate the time
  (`forBrick`: no moved lesson may be locked) and, with `lay` (the body of `POST /api/v1/board-tray/lay`: the part, its `partKey`, where and in which
  room), the brick is laid IN THE SAME TRANSACTION, after the moves, through `BoardTrayService.layIn(tx, …)`: every check and lock of Att lägga (the
  part's picture, Direkt's question, the room the generator would not take, the hand edit's judge, which reads the room the moves made). A lay that is
  refused takes the moves back with it, so nobody is left with a timetable moved for a brick that was not laid; `apply` then answers `laid` (the lesson
  made, or the parked lesson moved back). The post is locked before the lessons' rows, the order Att lägga takes them in. Without `lay`, `forBrick`
  writes the moves alone, as it did, and the page lays the brick itself. The undo of a swap with a lay is two steps: take the lesson laid back
  by the tray's own way, then send `undo`.
- **On the page: other rooms, and a brick through Gör plats (E5a, web).** The list of Gör plats asks with `otherRooms: true` (a drop on a taken time that
  asks only who stands there does not), says a lesson that is given another room beside where it moves (`sal A101 → C303`, in the page's own names:
  a proposal names rooms by id), draws it on the board (`kommer hit, i C303`), and sends the `room` of every move back to `apply` as it came, as
  does the undo, whose moves the gateway has reversed (`lib/swaps.ts` `applyBody`; `swaps.contract.test.ts` holds the page to the gateway's move, DTO
  and `makeRoom` so that a page that asks for other rooms cannot drop the room it was given). For a brick the way in is Att lägga: a lay the judge
  refuses (`MASTER_LESSON_REFUSED`) offers "Gör plats för den här tiden", which asks the gateway with the brick (or the lesson on the tray, by its id), the
  day and clock and the room in the form's fields, and `otherRooms`; applied, the request carries `forBrick` and `lay` (the lay body of the tray's own
  route, at the time and in the room the proposal says), so the moves and the lay are one transaction. A swap that laid a brick has **no Ångra** on its
  toast: the one press would send the moves alone, onto the time the laid lesson now holds, and the way back is two steps (see above), so the toast says that
  the schedule as it was before is saved as a version and is what to restore. The brick's Gör plats moved lessons under the page, so it clears the page's stack of
  earlier steps as a swap on the board does (`TrayPanel`'s `onSwapped`, which is not optional: a page that mounts the tray cannot leave it out), and not
  Ctrl+Z over a step before the lay (g526 L-3). The names of the rooms travel WITH the proposal into what the board draws (`PreviewedProposal.roomNames`, by the
  list that shows it): a list that goes takes only its own proposal away, a name that arrives after the proposal is in view draws again, and nothing is kept
  in a variable of the module (g526 L-6, L-7). The board shows one proposal at a time, as it always did.
- **One lesson's move is a proposal (g514 L-4).** A free time is answered by Gör plats with the single move, and `apply` takes it: the lesson is
  moved, locked and logged as any hand move is, after a safety version, and the undo is the move reversed. Not for a brick only.
- **Two applies at once (g514 L-6).** Two requests that are each valid alone (two lessons of one class moved to one place at once) are not
  serialised by the shared year lock, as two hand edits are not (measured on real Postgres, two applies and two PATCHes started together each double-booked
  the class and the teacher every time). Not changed here: the window is the part of one transaction between the clash read and the COMMIT, tens of
  milliseconds and not a few (about 15 ms for a school of 24 lessons, 40 ms for 600, 80 ms for 600 with a `lay`, the year's safety version and the tray's
  read being in it) and the same as a hand edit's, the year's exclusive lock (as Ta in takes it, g517 H-1) would make every hand edit wait for or refuse a swap with `SCHEDULE_BUSY`, and the
  rule that would close it for every writer is an exclusion rule on the master timetable's rows, which does not exist yet (`a_room_is_booked_once` is the rule
  of `RoomBookings` and says so itself: two admins can still double-book a room or a teacher in the MASTER timetable); it is a phase of its own.
- **Two applies that put lessons in the same room (g524 L-2, g526 L-1).** Not the same as the above: the room Gör plats gives is "the best free one", so two
  schemaläggare who ask the same question at the same time are given the SAME room for two different lessons, each apply finds it free when it reads, and
  both commit (measured on real Postgres: two lessons in one room, every round that raced). `apply` therefore takes one advisory lock for each room it puts a
  lesson in at its new time, in id order and before it locks any row (`src/swaps/swap-room-lock.ts`), bounded at five seconds like the year's own lock
  (409 `SCHEDULE_BUSY`): **the rooms it gives** (a move's `room.to`, and the room a `lay` puts the brick in) **and the rooms the moved lessons stand in and
  keep**, read in the one statement that reads the transaction's `lock_timeout` (g526 L-1: a lesson that keeps R1 on its new time and a lesson that is given R1 on
  the same time raced past a lock on the given room alone). The second apply waits for the first's COMMIT, reads a timetable that holds the room and is
  refused by the clash rule as any double booking is. It waits for nothing else: an apply of lessons that stand in no room and are given none takes no
  lock, but two swaps of lessons that stand in the same room now wait for each other for the tens of milliseconds one transaction takes, and a swap of lessons
  that stand in rooms and are given none now makes a read, a setting, one lock for each room and a setting back that it did not make before (measured on real Postgres:
  43 statements for one lesson in a room before, 47 now; 53 and 58 for two lessons in two rooms).
  **What it does not close, and the document says so:** a hand edit, a lay by Att lägga, Ta in and a restore take no room lock, so a swap racing one of them is
  as open as two hand edits are. (The lessons' rooms are read before their rows are locked; once the rows are held, a lesson that another writer gave another
  room in between stands in a room that was not held, and the apply answers `SWAP_STALE` and asks again, g532.) Only an exclusion rule on the master timetable's rows closes every writer, and it is a phase of its own (it must be
  `DEFERRABLE INITIALLY DEFERRED`: a restore makes the new lessons before it deletes the old). `probe-annan-sal.ts` (as-i, as-k) runs two applies at once for four rounds
  each and falls without the lock.

## Flera på en gång (E5b)

`POST /api/v1/master-lessons/bulk` changes many lessons of the grundschema in ONE transaction. It is a route of its own (`src/calendar/mass-edit.controller.ts`, `mass-edit.service.ts`,
`mass-edit-plan.ts`) and writes nothing itself: every lesson is written through the hand edit's own write (`MasterLessonsService.updateIn`), so it is judged by the one judge, locked when it
moves, logged, announced, its published lessons moved and the school asked in Direkt, exactly as a `PATCH` of that lesson alone. The body is `items: [{ lessonId, patch }]` (1 to 12, 16, 14 or 14 lessons by what is changed, or up to 22 units when only the lock is changed, see the caps below; a
patch has the fields a selection is changed in together and an undo can put back: `dayOfWeek`, `startTime`, `endTime`, `roomId`, `teacherId`, `coTeacherId`, `isLocked`, `isParked`, and
`propagate`, `expected` and `exempt` (the undo of a move says an exemption again), which mean what they mean on a `PATCH`), `onClash` (`CANCEL`, `PARK` or `KEEP`), `expectedClashing` (the lessons the question said clash), `dryRun` and `versionName`. A lesson changed to nothing
(a patch of only `propagate` and `expected`, or `{}`) is a 400 before anything is read: it would count as a lesson that goes (g535 L-8).

- **One transaction.** The year's lock, EXCLUSIVE (as Ta in and the other writers of many lessons take it: 5 s, 409 `SCHEDULE_BUSY`; a dry run takes the hand edit's own share), a safety
  version before the first write ("Före mängdändring"), then the writes. A request that fails for any reason that is not a lesson's refusal (the school's question in Direkt, a database
  error, a lock that ran out, the transaction's time) writes nothing at all, the version with it. **The year's lock is held for 15 s at most** (`MASS_EDIT_MAX_HOLD_MS`: the 5 s Generera waits for it
  and ten more), for a write and for a question alike (a question's share is what an exclusive waiter queues behind): Generera's save that meets it after its 5 s fails the whole run, and the
  hand edits of the year meet 409 `SCHEDULE_BUSY` meanwhile (g535 L-5). A request that needs longer is a 409 `MASS_EDIT_TIMED_OUT` with nothing written and `params.lessons`/`seconds`, and the page asks for fewer
  lessons at a time. What fits is the statements a request sends times the round trip to the database, plus its own computing. **The round trip to the production database is 17.2 ms** (median, p90 17.5, 50 `SELECT 1` one at a time, in the API's own log, #569, 2026-11-30), and the caps are counted at **20 ms**, so that a slower hour holds. **The cap is by kind** (`MASS_EDIT_CAPS` in `mass-edit.dto.ts`, a 400 above it in Swedish with the number and the kind, before anything is read; the page's selection holds the same numbers, `web/lib/mass-edit.ts`, and a test that reads the gateway's file holds them equal):
  **12 for a flytt, 16 for a change of room, 14 for a change of teacher and 14 for a parking**, and the lock alone by units (below). A lesson costs what its published lessons cost, so the caps are a number of statements and not of lessons: measured in a heavy school (four classes of 28 pupils and a guardian for every fourth, lessons Generera laid, a lunch rule, the real notification service, and a year wholly ahead, so that all 43 published rows of a lesson are written; main with #557, #558 and #560), with the statements counted at pg (`scripts/test/probe-mangd.ts` (mg-am) holds the school), a flytt of 14 lessons is 552 / 570 / 548 statements (the question / the write / the undo; 38 for each lesson and 39 fixed), a change of room of 18 is 509 / 527 / 545 (29 and 23), a change of teacher of 16 is 517 / 535 / 551 (33 and 23), a parking of 16 is 245 / 254 / 595 (37 to undo it, and 5) and 20 locks are 451 / 460 / 314 (22 and 20).
  The computing, measured as the process's CPU time plus the database's own time (its statement log), was 0.3 to 0.6 s and 0.7 to 1.5 s for these, and 1.8 s is allowed: the BUDGET (`MASS_EDIT_STATEMENT_BUDGET`) is (13.5 s − 1.8 s) / 20 ms = **585 statements**, of the 15 s the request may hold the year, and the cap of a kind is `floor((585 − fixed) / per lesson)` of the dearest of the question, the write and the undo (the undo is a request of its own that must fit). A request of more than one kind is held to the cap of the dearest (`capKindOf`: a teacher first, then a lesson set aside or put back, then a day or a clock, then a room). `probe-mangd.ts` (mg-am) holds every kind at its cap in the heavy school to the budget, and (mg-aj) does it with a published year in a lighter one. The caps are the lowest that hold when one thing at a time is made dearer than in that school (`(mg-ao)`): pupils named on every lesson (room 17, teacher 15, park 14), a huvudman with another school (shift 13, room 18, teacher 16, park 14), eight classes (shift 13), and lessons inside the class's lunch window (a lock 23 and an unlock 22 units, with #576 and #568 in); with #576 and #568 in, shift, room and teacher are one lower again, which the numbers allow for (g564). **Raise the caps when E7a's way A (the shared reading of `updateIn`) is in `main`**, and measure again (`e5a-tidsgranser.md`, `e5a-kinds/kinds.ts`). Before #558 a lesson that moved cost 76 statements and one with a new teacher 156, and the caps counted at 10 ms were 16, 18 and 8; a lesson costs 35 to 70 statements in a school with nothing published. One lesson short of fitting is still a 409 `MASS_EDIT_TIMED_OUT` with nothing written. The bound is the transaction's time: a statement that waits for a row somebody else holds is not cut at it and ends with its wait (5 s at most), so the year's lock can be held up
  to 20 s then. The alternative that was not chosen, to let Generera say "a mass edit is under way", needs a waiter to know who holds an advisory lock, which it does not, in five places. The classes whose published lessons moved or went are told once for the whole request (SCHEDULE_CHANGED once per person, `told` in the answer), as a restore tells them, and not once for each lesson.
- **The order is made.** A lesson whose new place overlaps another selected lesson's old place is written after that one, so a day shifted an hour goes whole whatever order the list is in
  (`orderOf`); so is a lesson that stays where it is and takes a room or a teacher another selected lesson holds there and lets go of (a row of rooms, each taking the next one's). What is refused is tried once more when something went through after it. Each try is in a savepoint: a lesson the judge refuses is rolled back and left as it was. The loop
  holds no rule; `mass-edit-plan.spec.ts` holds it against EVERY clash-free timetable of three lessons on three places (every selection, every change, the list in both orders): the timetable
  it leaves has no clash, every lesson is written or refused once, a lesson refused is refused again alone on what was left, when some order writes every lesson the loop does (also on
  sampled worlds of five lessons), and the undo puts the timetable back exactly.
- **A block's card is moved as a card** (g535 L-7). The lessons of a parallel block that stand together in one slot are a card, and a hand edit moves them as one (`POST /master-lessons/block-card`:
  judged together, the block locked whole, a block on the same times taken along). A selection that holds a whole card and changes its lessons in time alike (`dayOfWeek`, `startTime`, `endTime`,
  and `propagate` and `expected`, nothing else) moves it so, in this transaction (`MasterLessonsService.moveBlockCardIn`, the card move's own write, as `updateIn` is `update`), and each of its lessons is
  answered `card: true`, with `lockedByMove` for every lesson the move locked (the block's other cards among them: the first lesson of the card says them as `lockedLessonIds`, and the cards of a block on the
  same times that moved with it as `followedLessonIds`). A card is **found** by the lessons standing together: one lesson of each post of a block, in one slot, every lesson of the block that stands there named
  (`cardsOf`, as `readLessonBlock` reads the block); a card that is not whole in the selection is not a card and its lessons are written one by one, split as a hand edit splits them (`BLOCK_SPLIT` is in the
  answer). A post alone in its block on another's times is a card of one lesson, as in the card move. A lesson that stands against a rule on purpose, a lesson set aside, and lessons changed in anything but time
  are written one by one, because the card move ends an exemption and has no way to say it again. A block on the card's times (a term split's other half) is taken along as the card route takes it, unless its lessons are named in the selection too: each half is then moved as the selection says and the card takes nothing, because the card of one half would carry the other to its day and the half written after it carry it back, with both answered as gone where they were sent (g545, `probe-mangd.ts` (mg-aa)). **The undo of a card** is its lessons' own patches (the time they held, expecting the time the move gave) and,
  on the first, what a card's undo says: `card: { follow, leave, unlock }`, the words of the card route (the block on the same times that the move took, the lessons that stood where the card landed and joined it
  with the owner each had, and the lessons whose lock the move put on, which the undo takes off with `lockBlock`). Sent as the next request it finds the card again. A card is refused whole (`MASTER_LESSON_REFUSED`,
  `LESSON_IS_PLACED`, `LESSON_CHANGED`, `BLOCK_CARD_STALE`, `NOT_A_BLOCK_CARD`), counted as the lessons it has, and **not set aside by `PARK`**: its lessons would leave the block one by one. The classes are
  told once for the whole request, the card's lessons on the same list as the others. **An undo of a card whose block has lost a lesson** (a colleague has set one of the lessons the move locked aside) is refused
  as the card standing no longer as the move left it (`BLOCK_CARD_STALE`, the sentence names the lessons: "Blockets kort är inte längre helt: Spanska 7C är ställd undan … Lägg tillbaka lektionen från Parkering och ångra
  igen"; the 409 of a request told to cancel carries the lessons as `missingLessonIds`, once each and the first five), and not as "changed by somebody else" (g545 L-6); a lock that cannot be taken off for any other reason stays `LESSON_CHANGED`. **A card's undo said on two lessons of the
  same card** is a 400 before the year's lock and the version (g545 L-7: the look for the cards is made once before the lock for a request that has two lessons with `card`, and only for those). Held by `mass-edit.service.spec.ts` (22 mutants on the finding, the write and the undo die) and `probe-mangd.ts` (mg-v to
  mg-z) against the real judge: the block locked whole, the owner kept, one version, the undo putting time, owner and lock back exactly, a lesson that joined the card left where it stood, and one notice for the
  card's people.
- **A ring is said, and not set aside** (g535 L-6). Two lessons that take each other's teacher (or room, or place) at one time are refused in every order, as each is refused because of the other. The
  lessons left refused that wait for each other (`ringOf`, by the relation the order is made by) have `ring: true` and the sentence "Lektionerna väntar på varandra…" after the judge's own, and `PARK`
  does not set them aside: they clash with each other and with nothing else. Two lessons wait for each other only when they could be in each other's way at all (they are held against one of the same
  things: a teacher, a room, a class) and do not end clashing with each other: a lesson of 7A moved an hour on and a lesson of 8B moved an hour back stand over each other's places and are
  refused for the lessons beside them, which is no ring (they are set aside as any clash), and two lessons of one class moved to overlap each other are refused in a swap too (g544; (mg-q), (mg-r),
  (mg-s)). A ring over pupils that two groups share has no key in common and is not found: it is refused and set aside as a clash. The way the sentence names is open: Byt plats for lessons that exchange times, and for teachers and rooms a lesson set
  aside, the other changed, the first put back (`probe-mangd.ts` (mg-n) does it against the real judge). A ring is not made possible by the route: it would park and put back a lesson in the middle
  of a request, with a log row, a calendar move and the school's question in Direkt for each, which the request that was asked does not say.
- **What cannot go.** A clash (`MASTER_LESSON_REFUSED`), a lesson somebody has changed since the page read it (`LESSON_CHANGED`: the patch's `expected` is held to the lesson under its row
  lock) and a lesson written from a förläggning (`LESSON_IS_PLACED`) are the lessons that cannot go. `onClash: "CANCEL"` (the default) writes nothing and answers 409
  `MASS_EDIT_HAS_CLASHES` with flat params ("20 go, 2 clash"): `going`, `clashing`, `changed` and `placed` (how many were changed by somebody else and are a förläggning's), `ring` (how many wait
  for each other), `parkable` (how many `PARK` would set aside: the lessons the judge refused for a clash that are neither a ring nor a card; the sentence ends by offering to park the rest only when
  the rest is all of them, and says what goes when none of them can be parked, g544 L-5), `lessonIds` (the first five, in the order of the request, comma-joined) and `reasons` (each rule once, under 200 characters), and the sentence names the first as the judge said it: the
  undo of the toast is sent without a question before it, and says which lesson and why (g535 L-9; the problem forwards flat params only, and `mass-edit.service.spec.ts` sends it through the filter); `"PARK"` writes the rest and sets the lessons that CLASH aside on the tray (a lesson that was changed by
  somebody else, or is placed, is not "in the way", and is left as it is and said). A dry run answers `parked: 0` whatever it is told, because it parks nobody: the page counts what a `PARK` would set aside from the
  lessons of the answer (`REFUSED`, `MASTER_LESSON_REFUSED`, no `ring`, no `card`: `parkableOf`, `web/lib/mass-edit.ts`).
- **A question is the same request.** `dryRun: true` runs the SAME code and rolls it back: the answer ("20 go, 2 clash", with each refused lesson's sentence and reasons) is what the request does when
  it is sent, for the timetable as it then stands (a lesson that has changed in between is refused as `LESSON_CHANGED`). A dry run is not asked the school's question in Direkt: it keeps the
  write that question is thrown after, so that the lessons after it are judged with it there, and nobody is reached. `probe-mangd.ts` holds that the question and the request agree lesson for
  lesson on a real database, and `probe-direkt-fragan.ts` (k) that the real request is refused whole before the school has answered and goes after.
- **KEEP: what clashes stands where it stands** (g553). `onClash: "KEEP"` writes the lessons that go and leaves the others as they are: nobody is set aside, no 409, the answer says `REFUSED` with the judge's sentence for each, and a request in which nothing goes keeps no version.
  It is the choice for Byt sal and Byt lärare, where setting a lesson aside for the sake of a room would take its place from it. A lesson that waits for the place (the room, the teacher) of a lesson that stays is refused with it
  and is never written over it: the refused lesson is rolled back to its savepoint, so the lessons after it are judged with it standing where it stands (`probe-mangd.ts` (mg-af): a chain of three, in both orders, books no room
  twice, and the same lessons without a clash go whole).
- **The write is held to the answer it was sent for** (g553). `expectedClashing` is the ids of every lesson the question (the dry run) refused. With `PARK` or `KEEP`, a lesson that is refused now and is not among them is a lesson the
  question said goes, and **nothing is written**: 409 `MASS_EDIT_ANSWER_CHANGED` with flat params `going` and `clashing` (the new numbers), `newClashing`, `lessonIds` and `names` (the new lessons, the first five, in the order of the
  request, under 200 characters) and a sentence that says them and asks for a new question. The check is before the setting aside and before the notices, and the error rolls the transaction back, the lessons written before it with it.
  **`PARK` is held to what the question said it sets aside too** (g563): `expectedParked` is the ids of the lessons the answer said are set aside (a clash that is no ring, no card and not on the tray). `expectedClashing` holds every
  lesson refused, and a ring and a card are in it though they are not set aside; a colleague's change can dissolve the ring or make the card one lesson. A lesson that would be set aside now and is not in `expectedParked` is a lesson the
  question said stays, and nothing is written: the same 409, whose sentence says that the lesson was to stay. Left out, there is no such check. `KEEP`, `CANCEL` and a question ignore it.
  A number would not do: the right number can be the wrong lessons. Fewer clash than the question said (a colleague freed the room): the write goes through, the lessons of the list that went are in `noLongerClashing`, and the page says
  that it was fewer. A lesson that was changed by somebody since the question (`LESSON_CHANGED`) counts as one that clashes now, as it stops a lesson the question said goes. Left out, the rule is as it was. `CANCEL` and a dry run ignore
  it. `probe-mangd.ts` (mg-ag) asks it in 150 seeded random worlds, a colleague changing one or two lessons between the question and the write: never a lesson set aside that the question did not name, KEEP sets nobody aside, a 409 leaves
  the table and the versions as they were, and no room or teacher is booked twice by the write.
- **The choices are a field of their own** (g553 L-10). The 409 `MASS_EDIT_HAS_CLASHES` has the explanation as its message ("1 av 2 lektioner går och 1 krockar, så ingenting ändrades. Först i listan: …") and the sentence of what may be
  chosen ("Välj att ändra de som går och parkera resten, att ändra de som går och låta resten stå kvar, eller att avbryta.") in `params.choices`, under 200 characters: the dialog shows both, and the toast of a refused undo shows the explanation
  only. It names `PARK` only for the lessons it sets aside (g544 L-5).
- **A request that changes the lock alone may be larger** (g553). When every patch says `isLocked` and nothing but how (`propagate`, `expected`) and the exemption an undo says again (`exempt`), the lessons are not asked of the judge and cost the
  same in every school. Measured with the statements counted where pg sends them (`probe-mangd.ts` (mg-ai) holds it): **13 statements for each lesson locked or unlocked in a school without a lunch rule (22 with one, below), 14 for the undo, 32 for the undo of an unlock that ended an exemption**
  (the exemption is said again and the judge is asked), over 14 for the version and the year's lock. A request is counted in **units, a lesson 1 and a lesson with an exemption 2** (`exempt` in the patch, or an unlock of a lesson that has
  one), and holds **22 units** (`MASS_EDIT_MAX_LOCK_UNITS`): in a school with a lunch rule and generated lessons a lock asks the judge for the class's break (#557) and costs 22 statements (21 with `propagate: false`, which is what the page sends) for a lesson outside the class's lunch window and 23 and 24 inside it (the undo of an unlock, which locks again), so 22 without an exemption are 504 to 580 statements, under the budget of 585 (25 are 570 outside the window and 632 inside it, and 23 are over it with #576 and #568 in), and 11 with one about 400 (70 were 1 625, over the old budget of 1 300), in ONE transaction and never
  divided (a request cut in two is not atomic and has two undos). More is a 400 in Swedish before the lock of the year and the version ("ändringen av låset är för stor: 12 lektioner räknas som 24 …"), and 17 to 22 lessons that are changed in
  anything else is a 400 as 20 always were. A card is the lessons of its whole block, which the page counts before it asks, and unlocking a lesson with an exemption ends the exemption (`EXEMPTION_ENDED` in the answer, the lock it rests on is
  off) and is said before the write and restored by the undo.
- **A lesson of a parallel block that is set aside leaves the block** (g553). A selection that sets a whole card aside (`isParked: true` for each of its lessons, which `PARK` never does: the lessons would leave the block one by one) does what
  Parkera does for one lesson and for each, and says it before it writes: each lesson of the answer, a question's too, carries `BLOCK_SPLIT` with the block's name. The undo puts every lesson back where it stood, in its room, with the lock it had
  (`probe-mangd.ts` (mg-ah): a card of a block that was locked, and one that was not).
- **The undo is the same request backwards.** The answer carries `undo`: for each lesson written (and each set aside) the values it held before, in the reverse order, each expecting what the
  change gave it (the lock a move put on a lesson is taken off again; a lesson set aside is put back where it stood). The page sends it as `items`, with `CANCEL`. **The undo of a parking** (the clash `PARK` sets aside, or a plain step with
  `isParked: true`) says where the lesson stood (`dayOfWeek`, `startTime`, `endTime`), its room and its lock, and waits for the lock the lesson holds (`expected.isLocked`): lifting a lesson off the tray is a placement
  and is judged against the day and time it is sent with, a lift that says nothing of the lock is a move by hand and locks the lesson (`isLocked: false` with `isParked: false` is the one the gateway does not lock for,
  `restoresTheTray`), and a lock a colleague has set or taken off meanwhile is `LESSON_CHANGED`, not written over (g553).
- **The same undo twice writes nothing** (g563 L-1). A request in which every lesson that goes already stands as asked (a double click on Ångra, two tabs) is answered as it was (`going` is the number of lessons) with `versionId: null` and no `undo`: no version is kept and no line of the log is written. One lesson that does not stand as asked makes it a write as any other. A patch of `null` on a day, a time, a lock or a parking names no change and is a 400 ("varje lektion säger vad den ändras till"); `null` on a room, a teacher or a co-teacher clears it (g563 L-5).
- **What a request says when it cannot start.** More lessons than any request takes is a 400 whose message is the Swedish sentence with every number (`tooManyLessonsSentence`: the validator holds only the size of what it looks at, 100, and the filter puts every validation error under one English `detail`, which is why the service says it) (g563 L-3). A lesson a colleague has taken away is `404 MASS_EDIT_LESSON_GONE` with `params.count` and `params.lessonIds` (the first five): the row is gone and so is its name, and the page names the lessons from its own selection (L-4). The 409 `MASS_EDIT_ANSWER_CHANGED` names the lessons with their day and clock ("Matematik 8B tisdag 08:00"), so that two lessons of one class and subject can be told apart (L-2). A request that changes the lock alone is told the sentence of a class with no lunch break without ", också med Lägg ändå", an answer a lock cannot give (L-8).
- **Three things that look like faults and are chosen or left** (g563). **L-6:** a block with one lesson locked and the others not (which a hand edit of a single lesson can make) comes back from Parkera's undo with every lesson in the state the block has, since lifting a lesson of a block off the tray sets its lock as the block's: the lock is the block's and not a lesson's, and the state a block was in that is neither is not kept; it is rare, loses no lesson and no place, and is not corrected here. **L-7:** the undo of a change of teacher in a published school writes the published lessons' teacher rows again (`CalendarLessonTeachers`), with new `id` and `createdAt` and the same content: the set statements of `propagateTemplateChange` replace the rows (delete and insert) instead of changing them one by one, which is what keeps the statements the same for any number of rows; nothing points at the row's `id`. **L-10:** two lessons that want the same free teacher or room at the same time are decided by their order in the request: the first goes and the other clashes (`KEEP` leaves it, `PARK` sets it aside). The number that go is the same for every order, but which lesson goes is not, and the order of the page's selection decides it.
- **Not in this route:** removing lessons, and what changes the lessons' classes or pupils. The selection bar still deletes one lesson at a time.
- **What it says beside the lessons.** Each lesson that went carries what a `PATCH` of it alone says (`warnings`: behörighet, ämnesfördelning, lärarens dag, restid, a block split, an exemption ended) and `lockedByMove` when the server locked it.
- **The page: Flytta, Byt sal, Byt lärare, Parkera, Lås, Lås upp** (`web/components/schedule/mass-edit-dialog.tsx`, one dialog and a `kind`; `web/lib/mass-edit.ts`; the selection bar's buttons, the dialog fetched at the first press). The page computes the
  patches (`shiftPlan`, `roomPlan`, `teacherPlan`, `parkPlan`, `lockPlan`), and sends only the lessons a change touches, each with `expected` what it saw (a lesson that has the room, the teacher, the tray or the lock already is counted and said,
  and a lesson a shift takes out of the week or the day is not sent and the dialog says so): the undo then takes off the locks the request put on and no other, and a lock a colleague set is never the undo's to take off. **Flytta, Byt sal,
  Byt lärare and Parkera are asked** (`dryRun`, "Pröva": 18 go, 2 clash, the first five clashing lessons by name with the judge's sentence, a ring said once, what else the move locks or takes along, and the warnings); Parkera has nothing to
  choose and asks as the dialog opens, and says which blocks its lessons leave. The write is **the same items, held to the answer** (`expectedClashing`: the ids of every lesson the question refused): **`KEEP`** leaves what clashes where it is
  (the first choice of Flytta and the only one of Byt sal and Byt lärare), **`PARK`** sets aside what can be (Flytta's second choice, offered only when something can), `CANCEL` is sent when nothing clashed, so that a lesson that begins to clash
  since is a 409 and not left or set aside; a 409 `MASS_EDIT_ANSWER_CHANGED` says the new numbers and the lesson's name and the dialog asks again, and a lesson that clashed in the question and goes now is written and the toast says it was more
  than the question said. A 409 `MASS_EDIT_HAS_CLASHES` is said with its explanation and `params.choices`; the toast of a refused undo has the explanation only, and **Ångra igen**. **Lås and Lås upp are not asked about** (they take nothing
  another lesson holds): the dialog lists the lessons by name, says how many the card's whole block makes them and which have an exemption on purpose that an unlock takes off (Ångra puts it back), and they are counted in the gateway's units
  (`MASS_EDIT_MAX_LOCK_UNITS`, `lockUnits`: a lesson 1, an unlocked lesson with an exemption 2), up to `MASS_EDIT_MAX_LOCK_UNITS` in one transaction, never divided; the old road lesson by lesson is gone. A button that is off for more lessons says why in text on the bar
  that it points to (`aria-describedby`), and Flytta reaches as far as the school's week (`lastDay`, five days or seven), not as far as the marked lessons. The school's question in Direkt is asked around the write and around the undo (a school that
  has taken its answer back is asked again, and the undo is sent anew). The toast says what was done and for Flytta how many lessons it locked (`lockedByMove`), with **Lås upp** for those and no others (`expected.isLocked: true`), and has Ångra for
  15 s. The page's undo list is cleared by Flytta only. The kinds that are judged hold what a request of the kind takes (`MASS_EDIT_CAPS`, one number for each of the four kinds, counted at 20 ms: see the cap above), the bar says which button is off and for how many, and the dialog says the number
  that holds for the kind chosen (`web/lib/mass-edit.contract.test.ts` holds the caps, the units, the codes, the choices and the patch's fields to the gateway's files).

## Lesson participants (multi-class & individual students)

A lesson keeps its primary class but can additionally contain **extra classes**
and/or **individual students from any class** (joint activities, electives,
support lessons). Data model: `MasterLessonGroups` / `MasterLessonStudents`,
mirrored to `CalendarLessonGroups` / `CalendarLessonStudents` at publish.

- **Editing** — the Add-lesson dialog has class chips (extra classes) and a
  searchable student picker; Duplicate carries participants along. The
  `PATCH /master-lessons/:id` endpoint accepts `extraGroupIds` / `studentIds`
  replacements.
- **Conflicts** — server and client validation treat a lesson as occupying
  *all* its classes, and an individual participant is busy whenever their own
  class has a lesson, they attend another lesson individually, or (symmetric)
  a lesson of their class is being placed. Grid cards show `+N` (extra
  classes) and `⊕N` (individual students).
- **Slot finder** — participant students' home classes must be free and their
  other individual lessons block the slot.
- **Publish** — participants are copied onto every materialized calendar
  lesson.
- **Attendance** — the teacher's attendance roster, on the web
  (`useLessonRoster`) and in the teacher app (`fetchRoster`), reads
  `GET /api/v1/attendance/lessons/:id/roster`, which asks the one roster
  reader (`src/calendar/lesson-roster.ts`): the primary class, every extra
  class, their teaching groups and individual participants, active pupils
  only (deduplicated); recording works unchanged.
- **Student visibility** — RLS `*_participant_select` policies on
  `MasterLessons`/`CalendarLessons` make participant lessons appear in
  students' schedules automatically (individually or via their class being an
  extra class), on top of the primary-group policy. On `CalendarLessons` an
  extra group that is one of the student's teaching groups counts too (a SvA
  group joined to another class's svenska), and
  `calendar_lesson_groups_member_select` shows them that extra-group row, as
  their guardian sees both (20261208090000).

- **Versions** — snapshots capture participants and restores recreate them.
- **Regeneration** — participant lessons are treated like locked lessons even
  when unlocked: preserved verbatim, subtracted from the primary class's
  demand, and forwarded to the solver as fixed blockers covering *all* their
  classes (`FixedLesson.extraGroupIds`).
- **Reports** — the per-class attendance report counts records by the
  *student's* class (not the lesson's primary class), so electives and
  multi-class lessons land in the right class's numbers.

Remaining by design: the generator never *creates* participant lessons — they
are manual constructs (use the open-slot finder), which regeneration now
always preserves.

## Återställning i Direkt (E9, g520 M-3, g522 M-4 och M-5)

En återställning (`POST /api/v1/schedule-versions/:id/restore`) byter ut årets grundschema mot versionens. Förut raderades alla lektioner och gjordes om med nya id; nu behåller en lektion som versionen håller, oförändrad eller flyttad, sitt id (en oförändrad i Direkt sedan g527, en flyttad sedan C av g534, och båda i Utkast sedan g534, se nedan), och bara en lektion som är ny får ett nytt. De publicerade lektionerna hänger på mallen genom `CalendarLessons.masterLessonId` (`ON DELETE SET NULL`), och en publicering nycklar på (mall, datum). Förut stod därför varje publicerad lektion kvar föräldralös efter en återställning i Direkt och nästa publicering lade ut samma vecka en gång till: sex lektioner blev tolv, två på varje tid. Nu förs återställningen ut till kalendern i samma transaktion, lektion för lektion som en handredigering gör det (`src/calendar/restore-calendar.ts`):

- **En lektion vars mall versionen håller oförändrad är den lektion året har.** Den görs inte om och dess rader rörs inte: en vikarie, en ändrad sal, en anteckning och en lektionslogg på en av dem står kvar, och nästa publicering finner nyckeln och lägger inget till. "Oförändrad" är allt en kalenderrad görs av (ämne, klass, lärare, medlärare, sal, veckodag, tider, veckor och datum, andra grupper, namngivna elever) och om lektionen står på brickan. Det som inte ingår, låset, vem som äger lektionen, en förläggning och ett undantag, sätts till versionens på lektionen där det skiljer, och ingenting skrivs där det inte gör det (`ownershipChanges`). **Tillsammans är det varje fält en version bär** (`VersionLesson`: ämne, klass, lärare, medlärare, sal, veckodag, tider, parkerad, veckor, datum, andra grupper, namngivna elever, lås, ägare, förläggning, undantag; ett block är inget fält på lektionen, det följer av kraven): en lektion som skiljer sig i något av dem skrivs om eller görs på nytt och behåller aldrig ett gammalt värde. `schedule-versions.service.spec.ts` har en post för varje nyckel i `VersionLesson` (en ny nyckel är ett typfel där tills den har sin post), och `(rw)` i probern återställer en lektion som skiljer sig i exakt ett fält, för vart och ett av de arton, och jämför året med versionen fält för fält (g518 L-9). Webbens jämförelse säger ägare och förläggning på samma sätt som lås och undantag. **Lektionens id är aktivitetens id i SS12000-flödet** (och händelsens `activity`): en lektion som gjordes om för ingenting filades som borta och ny, och varje händelse i den flyttade till den nya aktiviteten. En återställning av en version som är det skolan har ändrar därför ingenting i flödet: ingen version rör sig och ingen gravsten filas (`(rv)` i probern). Att göra triggern kolumnmedveten, så att en händelse inte byter version när bara lektionens id byter värde, hade tigit om en aktivitet som ändrats på riktigt: händelsens `activity.id` ÄR lektionens id.
- **En lektion som versionen har kvar men på annan plats är samma lektion, flyttad: den skrivs över på plats under sitt id (bara de kolumner som skiljer, `placeChanges`) och dess framtida rader flyttas på plats** (en annan sal, lärare, veckodag, tid eller andra veckor). Vilken lektion som är vilken avgör `pairTemplates`: samma ämne, samma klass och samma övriga grupper och namngivna elever, och bland dem den av versionens lektioner som liknar den mest: först den som har flest av veckodag, start och slut lika (raden står på en dag och en tid, och det någon gjort den dagen, en vikarie, en anteckning, en lektionslogg, hör till dagen), sedan flest av lärare, medlärare, sal, veckor och datum lika; vid lika går lägre id och versionens första före. Två pass av en klass och ett ämne vid samma tid på olika dagar vars salar eller lärare har bytt plats ska alltså behålla sina rader var de är (g527). Raderna följer sal- och lärarreglerna i läget `publish` av `propagateTemplateChange` (en malländring som når rader skolan har kört sina dagar på), inte `update`-lägets, som skriver över en sal och tar ledaren även under en vikarie: veckodagen i radens egen vecka och den återställda tiden i skolans klocka; en sal bara på en rad som ännu står i den sal lektionen lämnar, så en sal som ändrats för en dag blir kvar; läraren bara på en rad vars lärare är den lektionen lämnar och som ingen vikarie har tagit, så vikarien följer med lektionen; en anteckning följer med. En rad som den nya mallen inte kan stå på (en vecka den inte kör, utanför dess datum, eller en dag som redan har varit) tas bort. Flytten görs med några få uttalanden för alla lektioner, inte ett per rad: en återställning som flyttar varje lektion i en skola når tiotusentals rader. **Två saker görs inte vid flytten**, som när en lektion flyttas för hand i Direkt (`update`-läget gör dem inte heller, "avvikelse 3" i `propagate-template.ts`): *landningsdagen* frågas inte (läget `publish` tar bort en rad som landar på ett lov eller en klassens stängning och ställer in en som landar på en lärares eller sals stängning), så en rad som landar på ett lov eller en stängning står kvar som den är, och nästa publicering rör inte en rad som redan finns; och *medlärarens rad* skrivs inte (läget skriver bara ledaren). Att fråga landningsdagen vid en flytt i Direkt är en egen ändring, av en handredigering och en återställning tillsammans, och är inte gjord här.
- **En lektion som flyttas behåller sitt id (C av g534)**, så raderna lämnar aldrig sin lektion (förut gjordes lektionen om och raderna lades under den nya, `relinkCalendarRows`, som är borta) och de som redan har hänt följer med utan särskild omläggning. För SS12000 är det en lektion som ändras i stället för en som begravs och en som föds: ingen gravsten, ingen ny Activity, och en Activity får en ny version bara om det den säger ändras (ämne, klass, lärare, medlärare, första och sista dag, bricka: inte veckodag eller tid, som är händelsernas). Händelserna för de flyttade raderna flyttar. Två saker att hålla fast: handarbetet läses **före** lektionen skrivs över (en rads sal jämförs med lektionens, som skrivningen ändrar), och `keepExemptions` sägs före första skrivningen (en `UPDATE` av en lektion med undantag som byter dag tömmer undantaget om triggern `MasterLessons_exemption_ends` får avgöra; en `INSERT` gjorde det aldrig, så det är en ny väg till samma trigger). **Det som går tas först** (g543 L-2): raderna av en lektion versionen inte har kvar tas och lektionen raderas före skrivningarna, i Direkt också, så att en lektion versionen lägger på tiden för en som går inte står bredvid den under återställningen (en regel mot två lektioner av en klass på en gång, en `EXCLUDE` på `MasterLessons`, skulle annars neka en återställning vars slutläge är tillåtet). Raderna först, lektionen sedan: raderna hittas genom sin lektion, och raderas den först släpper de bara sin mall (SET NULL) och står kvar föräldralösa. Hålls av `(rd)`, `(rv)`, `(rv2)` och `(rx2)` i probern och av ordningsprovet i `schedule-versions.service.spec.ts`.
- **En lektion som versionen inte har kvar förlorar sina framtida rader**, som en handborttagning tar dem (`reconcilableLessons`: still-SCHEDULED, ännu inte påbörjade, utan närvaro). En lektion vars andra grupper eller namngivna elever ändras räknas inte som samma lektion: kalenderraden bär sin egen kopia av dem, som en handredigering inte skriver om, så den lektionen ersätts. En lektion som är ny i versionen får inga rader förrän kalendern nästa gång genereras, som en lektion som läggs till för hand, och en lektion vars veckor vidgas får dem då.
- **Det som har hänt följer sin lektion eller står kvar**: rader med närvaro, inställda rader och dem som redan har börjat ligger kvar på dagen de hände. De hör till lektionen de var (och flyttas över med den) eller, om lektionen tas bort, förlorar sin mall som när en lektion tas bort för hand.
- **En parkerad lektion är samma lektion** (g527). Att en lektion står på brickan i versionen och är lagd nu, eller tvärtom, gör den inte till en annan (`lessonKey` har inte `isParked`): en parkerad lektion behåller de publicerade rader den hade (att parkera för hand tar ingen), och en återställning flyttar dem som ett drag gör. Därför lägger återställningen av versionen före en Ta in (Ångra på toasten) tillbaka raderna där de stod, med vikarien, och tar dem inte av kalendern.
- **Skolan frågas som vid varje ändring i Direkt som når familjer** (`requireDirectReachAnswered`), med antalet rader som flyttades och som togs, efter att de har rörts och i transaktionen. Nekas frågan, `409 DIRECT_REACH_UNANSWERED`, rullas allt tillbaka, säkerhetsversionen med. Svaret bär `removed`, `moved`, `handChanged` och `lapsed` som platta tal. Frågan ställs en gång per skola, tills skolan byter läge.
- **Och skolan frågas igen, varje gång, när rader som någon har arbetat med tas bort** (`409 RESTORE_LOSES_HAND_WORK`, `requireHandWorkAccepted`). Det är en annan fråga än den förra: den gäller att familjer nås, och ett svar på den säger inget om en vikarie som tagits, en ändrad sal eller en anteckning, som inte kommer tillbaka av att man återställer säkerhetsversionen (den rymmer lektionerna och inget av dagarna). `handChanged` är raderna med en vikarie, en annan sal än mallens, en anteckning, en lektionslogg, en notis till vikarien, en elev flyttad till eller från lektionen för dagen, ett beslut om en lärares frånvaro eller en öppen vikariefråga som inte längre är som de var: raden är borta, eller (för en elev flyttad för dagen) ligger kvar men har släppt flytten. En rad som flyttas med sin lektion räknas inte för att den flyttas: den behåller vikarie, sal, anteckning, lektionslogg och beslut. En elev som är flyttad för dagen följer med så länge de två lektionerna fortfarande överlappar i tid; annars släpper databasen flytten (`CalendarLessons_pupil_moves_lapse`, som när en lektion flyttas för hand), och då räknas raden som handarbete som gått, och skolan frågas. **`lapsed`** (g531 L-5) är den delen av `handChanged` som ligger kvar i kalendern och har släppt en elevs flytt; resten är borta med sin lektion. Ett platt tal bredvid `handChanged` (som är oförändrad: båda tillsammans, och det talet skickas tillbaka som `confirmHandChanged`), additivt för äldre klienter. Versioner säger båda: rader som tas bort, flyttar som släpps, eller båda, var och en med sitt tal, och en gateway som saknar `lapsed` läses som förut. Raderna som kan tas hålls `FOR UPDATE` när de räknas (g527): en vikarie, en anteckning eller en lektionslogg som läggs på en rad efter räkningen och före svepet skulle annars tas bort med raden utan att räknas, så en sådan skrivning väntar i stället på återställningen och möter en rad som är borta. Frågan har sitt svar i begäran: kroppen `{ "confirmHandChanged": 3 }` säger att skolan har sett att tre sådana rader går, och en återställning som tar fler än så nekas på nytt med det nya talet. En återställning utan sådana rader frågar inget mer än den första frågan.
- **Familjerna får besked** (g527). Den första frågan lovar en notis, och en återställning som flyttar eller tar publicerade rader säger till om dem som en handredigering gör (`tellFamilies`): `SCHEDULE_CHANGED` till eleverna och vårdnadshavarna på de berörda lektionernas deltagarlista (`recipientsPerLesson`: klasserna, undervisningsgrupperna och de namngivna eleverna, och deras vårdnadshavare), med ämnet och tiden. En flyttad lektion säger sin nya plats, en lektion som togs den plats den hade. **En gång per person**, som en publicering i Utkast gör det (`tellClasses`): en elev vars vecka flyttade får ett besked, med den tidigaste berörda lektionen i veckan, inte trettio. Skrivs i återställningens egen transaktion efter båda frågorna, så en nekad eller återrullad återställning säger ingenting; mejl och push går efter commit som för varje notis. En återställning som inte flyttar eller tar något säger ingenting. I Utkast rör återställningen inga rader, och publiceringen som antar dem säger till.
- **Utkast frågar ingenting och rör inte kalendern, men behåller lektionerna** (g534, nästa avsnitt): grundschemat är ett utkast, de publicerade raderna står kvar och nästa publicering antar eller tar bort dem (`draft-publish.ts`). En rad antas bara av en lektion med samma extra klasser och samma utvalda elever (g549).
- **Ett Direkt-år utan publicerade rader** (g531 L-1) behåller också de lektioner versionen håller oförändrade, som ett år med rader: beslutet om en exakt parad lektion gäller varje återställning i Direkt. Inget flyttas eller tas, ingen frågas, ingen får besked, och svaret bär `calendar` med nollor. Före behöll det året inget, och en identisk återställning gav nya id på alla lektioner (tre gravstenar för Activity mätta) fast inga händelser fanns att flytta.
- Svaret på själva återställningen bär `calendar: { kept, moved, removed, handChanged, lapsed, told }` (i varje återställning i Direkt, med nollor när året inget har publicerat): raderna som står under en lektion som behölls (de rörs inte och räknas), raderna som flyttades på plats, raderna som togs, av dem de som någon hade arbetat med, hur många av dem som bara släppte en elevs flytt (`lapsed`) och hur många personer som fick besked, som Versioner säger i toasten ("220 personer fick besked."). Samma tal står i ändringsloggen.
- **Driftordning.** Inget av det här kräver en ordning mellan API:t och webben, och mellanläget är säkert åt båda håll. *Ny webb mot gammal gateway*: webben skickar ingen bekräftelse (`confirmHandChanged`) förrän en 409 har bett om en, och en gammal gateway ber aldrig om en, så den återställer som den gamla gör (utan frågorna, och med de föräldralösa raderna om gatewayn är äldre än #522); svaret saknar `calendar`, och webben säger då bara att versionen är återställd. *Gammal webb mot ny gateway*: återställningen frågar, och den gamla webben kan inte svara: en återställning som tar handarbete nekas (409 `RESTORE_LOSES_HAND_WORK`, som en gammal webb visar som felmeddelandet) tills webben är uppdaterad. Det är nekandet, inte en förlust: ingenting skrivs. En återställning utan frågor går som förut. Mobilen har ingen återställning, och motorn rörs inte. API:t och motorn driftsätts vid varje merge, webben för sig.
- Att hålla fast: att "samma lektion" är allt en kalenderrad inte kan flyttas ut ur (`lessonKey`) och att "oförändrad" är allt den görs av (`templateKey`). Bevakas av `restore-calendar.spec.ts`; att en återställning flyttar raderna som en handredigering gör bevakas av `(rm)` i probern, som jämför dem rad för rad.

Provas mot riktig databas i `scripts/test/probe-aterstallning-direkt.ts`.

## Återställning i Utkast (E9, g534)

En återställning i Utkast (`replaceKeepingIds` i `src/calendar/schedule-versions.service.ts`) gjorde som i Direkt före g527: raderade årets lektioner och skapade versionens på nytt, med nya id. En publikation känner en lektion på dess id (`carryDraft` läser den publicerade ögonblicksbilden per master-id), så varje lektion såg raderad och varje utkastlektion ny. Mätt mot riktig databas (g534: ett år med 130 publicerade rader och tre lektioner, en vikarie på en rad): **130 inspelade poster** i `PublicationPendingRemovals` för en återställning som inget ändrar, **43 rader borttagna och 43 utlagda blanka** när en lektion flyttades (vikarien, en sal för en dag och anteckningarna borta, räknat som `PUB_DAY_OPS_LOST`), och **3 + 130 gravstenar** i SS12000-flödet (varje Activity begravdes och föddes på nytt). Nu, med samma `pairTemplates` som Direkt:

- **En lektion som versionen håller oförändrad behåller sitt id.** Inget skrivs, inget spelas in, inget har en publikation att anta, och Activity rör sig inte. Det som en mall lämnar utanför (låset, vem som äger lektionen, en förläggning, ett undantag) sätts till versionens där det skiljer, och inget skrivs där det inte gör det (`ownershipChanges`).
- **En lektion som versionen håller på annan plats** (en annan sal, lärare, veckodag, tid, veckor eller bricka) **skrivs över på plats under sitt id**, bara de kolumner som skiljer (`placeChanges`). Publiceringen ser då det den ser av en handredigering i Utkast, en lektion vars plats ändrats (`slotChanged`), och flyttar dess publicerade rader med den ena flyttregeln (`propagateTemplateChange`, läget `publish`): vikarien, en sal som ändrats för en dag och anteckningen följer med.
- **En lektion versionen inte har raderas, och en lektion bara versionen har skapas.** De raderades publicerade rader spelas in av databasen som för varje lektion ett utkast raderar (`MasterLessons_record_pending_removals`), och publiceringen antar eller tar bort dem, med samma villkor om deltagarna. Hela årets delete är borta: bara det som ersätts raderas, med id.
- **Undantag med flit** (E1b): triggern `MasterLessons_exemption_ends` tömmer ett undantag när en lektion byter dag, tid eller datum om satsen inte själv skriver det. Återställningen säger i transaktionen att den bestämmer själv (`keepExemptions`, som en kassering av ett utkast), och skriver versionens undantag där det skiljer: en lektion som läggs tillbaka över en ändrad tid behåller det versionen gav den, och ett undantag versionen inte ger tas bort.
- **Kalendern rörs inte här, ingen fråga ställs och ingen får besked**: publiceringen gör alla tre (`tellClasses`). Svaret bär inget `calendar`.
- **Låsen är Direkts**: årets lektioner hålls FOR UPDATE före säkerhetsversionen (`lockYearLessons`, först i `replaceWithVersion`, i båda lägena), så en handredigering som pågår invänts, ingen skriver över en lektion återställningen just parat, och en handredigering som landar medan återställningen väntar på raden finns med i säkerhetsversionen (g543).
- **En kassering av utkastet efter en återställning** går på id (`DraftService.discard`): lektionerna som skrevs över går tillbaka till den publicerade bilden, de som raderades skapas om under sina id och får sina publicerade rader tillbaka, de som skapades av återställningen tas bort.
- **Medlärare och bricka flyttar inga rader, i Utkast som i Direkt.** `slotChanged` jämför inte medlärare eller parkering, och med dem i skulle publiceringen räkna varje rad av en lektion vars bara medlärare ändrats som flyttad (mätt: 44 rader, och lektionens klasser får besked) utan att något flyttas och utan att medlärarens rad skrivs (`propagateTemplateChange` skriver bara ledarens rad, "avvikelse 3"). Bevakas av `(uh)`. En medlärare på redan utlagda rader är en egen ändring av utläggningen, i båda lägena.
- **Driftordning.** Inget kräver en ordning: ingen API-yta, ingen webb och ingen migrering ändras.

Provas mot riktig databas i `scripts/test/probe-aterstallning-utkast.ts` (`(ua)` en återställning som inget ändrar rör inget, inte heller SS12000-flödet; `(ub)` en flyttad lektion behåller vikarie och anteckning; `(uc)` undantag; `(ud)` ny och borttagen lektion; `(ue)` kassering efter återställning; `(uf)` varje fält en version bär; `(ug)` två lektioner vars lärare bytt plats; `(uh)` bara medlärare) och i `(pub-b)` i `scripts/test/prisma-adapter-probe.ts` (en återställning behåller id, och adoptionen av en lektion som görs om med samma innehåll, som Generera gör).

## Migration

```bash
DIRECT_URL=<owner direct URL> npm run migrate:deploy
                            # 20260712100000_lesson_locking_and_change_log
                            # 20260713080000_tier3_solver_and_job_history
                            # 20260713120000_co_teaching
                            # 20260713150000_lesson_participants
npm run prisma:generate      # needs no database
cd web && npm install        # socket.io-client, jspdf, jspdf-autotable
```

The owner connection goes on the command as `DIRECT_URL` (docs/DEPLOYMENT.md
§2): since Prisma 7 the CLI reads no `.env` and never `DATABASE_URL`.

Adds `MasterLessons.isLocked` + `coTeacherId`, `Subjects.requiredRoomType`, `TeachingRequirements.coTeacherId`, `ScheduleChangeLogs`, `ScheduleVersions`, `OptimizationJobs` (all RLS-protected, admin-only for the new tables).

## Engine

`optimization-engine` accepts `fixedLessons`, `previousLessons`, `weights` (incl. `teacherGap`), `rules` (lunch/max-per-day), room `type`, requirement `requiredRoomType` and `coTeacherId` in `POST /api/v1/optimize` (and the legacy `/v1/schedule`). Fixed windows are rounded outward to whole slots, so off-grid manual placements still block correctly. Covered by 14 tests in `tests/test_optimize.py`, including `test_co_teacher_prevents_overlap` and `test_lunch_break_rule_is_enforced`.

## En version vid varje publicering, och personalrummet får veta (E9)

- **En version vid varje publicering.** `POST /api/v1/publications` och den gamla `POST /api/v1/calendar/publish` sparar en version av grundschemat som det publicerades, i
  **publiceringens egen transaktion** (`ScheduleVersionsService.snapshotInTransaction`, efter loggraden): en publicering som nekas eller som ber om "Publicera ändå" lämnar ingen version, en
  som kraschar efter versionen rullas tillbaka med den, och en som står har sin återställningspunkt. Namnet är **publiceringens**, giltigheten som loggen säger den
  ("Publicering 2026-11-30–2026-12-18"; ett fönster på en enda dag heter bara dagen, "Publicering 2026-12-01", g520 L-6); versionslistan säger när den sparades, så dagen står inte i namnet. I utkastläget är grundschemat utkastet, och versionen är det som publicerades.
  Skola24 sparar ett bokmärke vid varje publicering på samma sätt. En version är ungefär 330 kB för en skola med åttahundra lektioner (423 byte per lektion, räknat på lektionens JSON utan elever) och rensas inte: `ScheduleVersions` har ingen gallring, och en skola som publicerar femtio gånger om året får ett par tiotal MB om året.
- **En publikation i Direkt säger till administratörerna** (g520 L-7): versionen den lämnar syns i en kollegas öppna Versioner först när listan läses om, så båda vägarna (`POST /publications`
  och den gamla `POST /calendar/publish`) säger efter commit `master_timetable_updated` utan lektions-id, bara till administratörerna (`draft: true`): personalrummets schema har inte ändrats. En nekad publicering
  lämnar ingen version och säger ingenting. Utkastets publicering säger till alla, som förut.
- **Generera säger till.** En körning som har skrivit veckan (`written` är inte null) har bytt ut grundschemat under den som har det öppet. Efter commit säger gatewayen
  `master_timetable_updated` utan lektions-id (en körning ersätter alla), och klienten läser året. I utkastläget hör bara administratörerna det, som för varje skrivare av utkastet.
  En körning som inte skrev något lämnade schemat som det var och säger inget. Läget läses i en egen transaktion efter commit, så körningens egen transaktion har de uttalanden den hade.
- **En återställning säger till.** `POST /api/v1/schedule-versions/:id/restore` byter ut grundschemat (en lektion versionen håller behåller sitt id, se "Återställning i Utkast" och "Återställning i Direkt"; en lektion som är ny får ett nytt). Efter commit säger `ScheduleVersionAnnouncer` samma sak
  (alla, eller bara administratörerna i utkastläget), och en återställning som nekas (en version som inte finns, `SCHEDULE_BUSY`) säger ingenting.
  Det gör meningen ovan sann: *any other change reads the year again*.
- **Hålls av** `src/publication/publications.service.spec.ts` (namn, samma transaktion, ingen version för en nekad publicering), `src/optimization/optimization-proxy.announce.spec.ts`,
  `src/calendar/schedule-version-announcer.spec.ts` och `scripts/test/probe-publicering-version.ts` (mot riktig Postgres: pv-a en publicering, pv-b den gamla vägen, pv-b2 en publicering vars version databasen vägrar står inte alls (loggraden och lektionerna rullas tillbaka med den, på båda vägarna), pv-c en nekad publicering lämnar
  ingen version men en loggrad, pv-d en återställning säger till en gång, i rätt läge, och en som nekas säger ingenting).
