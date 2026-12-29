"use client";

// Block i schemat: a parallel block's lessons on the grundschema as ONE card
// per slot.
//
// A block (TeachingRequirements."blockId", Parallella block) holds posts whose
// lessons the generator places at the same times — "Språkval åk 7" is Tyska
// för Ty7, Franska för Fr7 and Spanska för Sp7. On the grid that was three
// cards side by side that each moved alone, and a drag of one quietly broke
// what the generator had put together. Here the lessons of a block's members
// that stand in one slot (day, clock and weeks) are one card: it names the
// block and lists the members, a drag or a keyboard move of it moves every
// member as one move (PATCH /api/v1/master-lessons/block-card), and its dialog
// locks the whole block. A member moved ALONE — from a filtered view, a
// board, or its lesson dialog — splits the block: the drag asks first, and
// the save says so with "Flytta tillbaka med blocket" beside it. The gateway
// decides what a split means (src/calendar/block-lessons.ts).
//
// A POST ALONE IN ITS BLOCK ON ANOTHER'S TIMES HAS CARDS OF ONE. Dela i
// halvklass with one subject (hemkunskap: 6A:1 in the first period, 6A:2 in
// the second) writes a block per half with one post each, the second on the
// first's times. Each of their lessons is a card of its own, so its dialog
// has Lås blocket, which locks both blocks, and a drag of it takes the other
// half's lesson at its day and clock along, as a term split's two-post cards
// do. A post alone in a block on nobody's times is no block to the generator
// either, and its lessons stay lessons.
//
// LOADED ONLY WHEN THE YEAR HAS A BLOCK, as Mål mode and the requirements
// page's block panel are: /admin/timetable sat at 188.3 KB of its 190 KB
// budget. The page imports this file by hand once its timplan names a block,
// renders BlockHost, and asks the kit BlockHost hands it; every hook, dialog
// and write of the feature is here, behind that import.
//
// A lesson cannot name its post: it is found by the post's own key (group,
// subject), as everywhere else (lib/conflicts.ts, buildPupilBufferMap). A
// card's id is "block:" and its first lesson's id, so the page's lookups by
// lesson id pass a card by, and nothing the page does to one lesson is done
// to a card unless this kit says so.

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import type { LockedNote } from "@/lib/staffing-warnings";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import type { MessageLookup } from "@/lib/engine-message";
import { warningSentences } from "@/lib/staffing-warnings";
import type { MasterLesson, StaffingWarning, TeachingBlock, TeachingRequirement } from "@/lib/types";
import type { ScheduleHistory } from "@/lib/use-schedule-history";
import { createClient } from "@/utils/supabase/client";
import type { LessonChange, TimetableLesson } from "@/components/schedule/timetable-grid";
import { PossibleTimesChoices } from "@/components/schedule/possible-times-choices";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const CARD = "block:";

/** One slot of a block: the lessons of two or more of its members standing together. */
export interface BlockCard {
  /** "block:" + the first lesson's id: stable while the card's lessons are. */
  id: string;
  blockId: string;
  name: string;
  /** One lesson per member, by id. */
  lessons: MasterLesson[];
  /** Whether every member with a placed lesson stands here; false is a split block. */
  complete: boolean;
}

/** What a lesson write answers (PATCH /:id and PATCH block-card alike). */
export interface SavedWrite {
  propagatedLessons: number;
  removedCalendarLessons?: number;
  /** Of the removed rows, how many carried what the school had put on the day (a vikarie, a note, a room for the day, ...); absent from a gateway that does not say. */
  removedWithDayWork?: number;
  warnings?: StaffingWarning[];
  /** PATCH block-card: the block's lessons the card landed beside, with the owner each had. */
  joined?: { id: string; isGenerated: boolean }[];
  /** PATCH block-card: the lessons of a block on the same times that moved with the card. */
  followed?: string[];
  /** Låset vid en flytt (E4): the card's move locked its block whole; these are the lessons it locked, which its undo unlocks. */
  lockedByMove?: true;
  lockedLessonIds?: string[];
}

/** What POST block-card/split answers (E6-5): the card move's answer, and the body of the Ångra (`undo`), sent back as it is. */
export interface SplitCardWrite extends SavedWrite {
  /** The parts in the period as they stand now, the card's first. */
  lessons: { id: string }[];
  undo: object;
}

/** A step's Ångra is dropped, and not kept to be tried again, when the gateway's no is final: the card or a part of it has changed since. */
const finalForCard = (error: unknown): boolean => error instanceof ApiError && /^(MASTER_LESSON_REFUSED$|BLOCK_CARD_STALE$|BLOCK_SPLIT_CHANGED$|LESSON_IS_PLACED$|MERGE_|SPLIT_)/.test(error.code ?? "");

/**
 * A card move's undo: back where it stood, leaving behind what it took in
 * where it landed (`joined`) and taking back exactly the other term's card it
 * moved (`followed`), so a move that took none does not take one back. An
 * API older than `followed` gets the body it always got.
 */
export function moveBackOf<T extends object>(from: T, result: SavedWrite): T & { leave?: SavedWrite["joined"]; follow?: string[] } {
  return {
    ...from,
    ...(result.joined && result.joined.length > 0 ? { leave: result.joined } : {}),
    ...(result.followed ? { follow: result.followed } : {}),
  };
}

/** A lesson's PATCH as it answers: the write, and the lesson as written. */
export type SavedLesson = SavedWrite & Partial<MasterLesson>;

/** The page's own ways of writing, saying and opening, which the kit uses. */
export interface BlockActions {
  /** undoableUpdate: one lesson's PATCH, with its undo. */
  update: (
    lesson: MasterLesson,
    patch: {
      dayOfWeek: number;
      startTime: string;
      endTime: string;
      recurrence?: MasterLesson["recurrence"];
      startDate?: string | null;
      endDate?: string | null;
    },
  ) => Promise<SavedLesson>;
  /**
   * The page's drop: asked first when the lessons reach more than one class,
   * by the dialog that names them; `go` moves them (else the page's own move
   * of the first), `block` names a card in that dialog.
   */
  drop: (moved: MasterLesson[], change: LessonChange, go?: () => void, block?: string) => void;
  /** The page's validateChange: may this lesson stand there, `without` the lessons moving with it. */
  validate: (id: string, change: LessonChange, without?: ReadonlySet<string>) => boolean;
  history: Pick<ScheduleHistory, "write">;
  showError: (error: unknown) => void;
  /** The question before a change in Direkt that reaches families: asked around a card's first move (lib/use-direct-reach-ask.tsx). */
  guard: <T>(run: () => Promise<T>) => Promise<T>;
  /** The page's saved toast, with the sentence that says the move locked the block and the button that takes the lock off, when it did. `title`: instead of the page's saved sentence. */
  announce: (result: SavedWrite, lock?: LockedNote, title?: string) => void;
  /** The page's saved sentence ("Sparat. 3 lektioner i kalendern flyttades."). */
  title: (result: SavedWrite) => string;
  /** "Tyska · Ty7 · K. Ek · A12": a lesson as the page names it. */
  name: (lesson: MasterLesson) => string;
  openEditor: (lessonId: string) => void;
}

/** What the page asks of the blocks, once BlockHost has them. */
export interface BlockKit {
  /** The grid's cards: each card's visible members drawn as one. */
  grid: (shown: readonly MasterLesson[], toGrid: (lesson: MasterLesson) => TimetableLesson) => TimetableLesson[];
  /** A drag of a card holds every member, with the card's own lessons out of the way. */
  validate: (
    id: string,
    change: LessonChange,
    one: (id: string, change: LessonChange, without?: ReadonlySet<string>) => boolean,
  ) => boolean;
  /** Handles a move of a card, or of a member out of its card; false: the page's own move. */
  move: (id: string, change: LessonChange) => boolean;
  /** A card dragged while a period is shown (board-week.tsx): cut at the period's weeks and moved in them (E6-5). `from` and `to` are Mondays; false: not a card. */
  moveInPeriod: (id: string, change: LessonChange, period: { from: string; to: string }) => boolean;
  /** Opens a card's dialog; false: not a card. */
  open: (id: string) => boolean;
  /** A card's lessons, or with `whole` its block's placed lessons, for the bulk actions; undefined: not a card. */
  lessonIdsOf: (id: string, whole?: boolean) => string[] | undefined;
  /** The card a lesson is drawn in, by the card's id (what a selection of the card holds); undefined: the lesson stands alone. The overview draws each lesson in its own class's row and asks this to treat a block as one. */
  cardIdOf: (lessonId: string) => string | undefined;
  /**
   * The block's name for a placed lesson whose post shares a block with another post: such a lesson is split only as the block, on its card (the gateway refuses it
   * alone, SPLIT_BLOCK, also when the other posts have no lessons placed); undefined: the lesson can be cut alone.
   */
  wholeBlockOf: (lessonId: string) => string | undefined;
  /** Says why a card was not moved there, or not set aside; false: not a card. */
  refuse: (id: string, tray: boolean) => boolean;
  /** Says a save that split a block, with the way back; false: the page's own toast. */
  announce: (before: MasterLesson, result: SavedLesson) => boolean;
}

const slotOf = (lesson: MasterLesson): string =>
  [lesson.dayOfWeek, lesson.startTime, lesson.endTime, lesson.recurrence, lesson.startDate, lesson.endDate].join("|");
const keyOf = (lesson: Pick<MasterLesson, "studentGroupId" | "subjectId">): string =>
  `${lesson.studentGroupId}:${lesson.subjectId}`;
const clock = (time: string): string => time.slice(0, 5);
/** A lesson's or a card's button on the grid (timetable-grid.tsx marks each with its id). */
export const onGrid = (id: string, within?: Element | null): HTMLElement | null =>
  (within ?? document).querySelector<HTMLElement>(`[data-lesson-id="${CSS.escape(id)}"]`);
/**
 * The card that has the focus, when it is the card `id` (a lesson is in more than one grid when the view beside the board is open, each with its own button for it: the first in the page is the board's,
 * and a card focused in a week is not it) and the grid it is in, which the focus is given back to after the move.
 */
export const focusedOn = (id: string): { within: Element | null } | null => {
  const active = document.activeElement;
  return active instanceof HTMLElement && active.dataset.lessonId === id ? { within: active.closest("[data-lesson-grid]") } : null;
};
const hhmm = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * The year's cards, and the block of every lesson in one: from the posts'
 * blockId by (group, subject), over the placed lessons. A slot holding two or
 * more members is a card (a second lesson of one member there stands apart);
 * a lesson of a block alone in its slot stands apart from it. A block of one
 * post on another's times, or whose times another takes, has a card of one
 * in every slot.
 */
export function cardsOf(
  lessons: readonly MasterLesson[],
  requirements: readonly TeachingRequirement[],
  names: ReadonlyMap<string, string>,
  /** A block whose name has not been read (yet). */
  unnamed = "",
  /** Each block on another's times, or whose times another takes, to that block. */
  linked: ReadonlyMap<string, string> = new Map(),
): {
  cards: Map<string, BlockCard>;
  cardOf: Map<string, BlockCard>;
  apart: Map<string, string>;
  /** Each block's placed lessons. */
  byBlock: Map<string, MasterLesson[]>;
  /** The placed lessons of blocks of more than one post, by id, to the block's name (BlockKit.wholeBlockOf). */
  together: Map<string, string>;
} {
  const blockOfKey = new Map(
    requirements.flatMap((post) => (post.blockId ? [[keyOf(post), post.blockId] as const] : [])),
  );
  const postsOf = new Map<string, number>();
  for (const blockId of blockOfKey.values()) postsOf.set(blockId, (postsOf.get(blockId) ?? 0) + 1);
  const byBlock = new Map<string, MasterLesson[]>();
  for (const lesson of lessons) {
    const blockId = lesson.isParked ? undefined : blockOfKey.get(keyOf(lesson));
    if (blockId) byBlock.set(blockId, [...(byBlock.get(blockId) ?? []), lesson]);
  }
  const cards = new Map<string, BlockCard>();
  const cardOf = new Map<string, BlockCard>();
  const apart = new Map<string, string>();
  for (const [blockId, placed] of byBlock) {
    const name = names.get(blockId) ?? unnamed;
    const standing = new Set(placed.map(keyOf)).size;
    // How many members a slot needs to be a card: one for a post alone in a
    // block on another's times, whose card stands for the pair.
    const least = postsOf.get(blockId) === 1 && linked.has(blockId) ? 1 : 2;
    const slots = new Map<string, MasterLesson[]>();
    for (const lesson of [...placed].sort((a, b) => a.id.localeCompare(b.id))) {
      slots.set(slotOf(lesson), [...(slots.get(slotOf(lesson)) ?? []), lesson]);
    }
    for (const here of slots.values()) {
      const members = new Map<string, MasterLesson>();
      for (const lesson of here) if (!members.has(keyOf(lesson))) members.set(keyOf(lesson), lesson);
      const inCard = [...members.values()];
      if (inCard.length < least) {
        if (standing > 1) for (const lesson of here) apart.set(lesson.id, name);
        continue;
      }
      const card: BlockCard = {
        id: `${CARD}${inCard[0]!.id}`,
        blockId,
        name,
        lessons: inCard,
        complete: inCard.length === standing,
      };
      cards.set(card.id, card);
      for (const lesson of inCard) cardOf.set(lesson.id, card);
      for (const lesson of here) if (!inCard.includes(lesson)) apart.set(lesson.id, name);
    }
  }
  // A lesson Generera wrote from a förläggning is refused first as LESSON_IS_PLACED (lesson-split.service.ts asks it before the block), so it is left out: its editor says that, not the block.
  const together = new Map<string, string>(
    [...byBlock].flatMap(([blockId, placed]) => ((postsOf.get(blockId) ?? 0) > 1 ? placed.filter((lesson) => lesson.fromPlacement !== true).map((lesson) => [lesson.id, names.get(blockId) ?? unnamed] as const) : [])),
  );
  return { cards, cardOf, apart, byBlock, together };
}

/** The year's block names, as the requirements page reads them (same key). */
function useBlockNames(academicYearId: string) {
  return useQuery({
    queryKey: ["teachingBlocks", academicYearId],
    queryFn: async () => {
      const { data, error } = await createClient()
        .from("TeachingBlocks")
        .select("id, academicYearId, name, sameTimesAsBlockId")
        .eq("academicYearId", academicYearId)
        .order("name");
      if (error) throw error;
      return (data ?? []) as TeachingBlock[];
    },
  });
}

export interface BlockHostProps {
  academicYearId: string;
  lessons: readonly MasterLesson[];
  requirements: readonly TeachingRequirement[];
  actions: BlockActions;
  /** Hands the page its kit, and null when the host goes. */
  onKit: (kit: BlockKit | null) => void;
}

export function BlockHost({ academicYearId, lessons, requirements, actions, onKit }: BlockHostProps) {
  const t = useTranslations("timetable.blocks");
  const tCommon = useTranslations("common");
  const tDays = useTranslations("days");
  const tEngine = useTranslations("engineMessages") as unknown as MessageLookup;
  const locale = useLocale();
  const queryClient = useQueryClient();
  const { data: blocks } = useBlockNames(academicYearId);
  // The page's actions are new every render, and a translator need not be the
  // same function twice: the kit reads the latest of each through a ref, so it
  // changes only with the cards, and handing it to the page cannot loop.
  const acts = useRef(actions);
  acts.current = actions;
  const say = useRef({ t, tCommon, tEngine, locale });
  say.current = { t, tCommon, tEngine, locale };
  const [opened, setOpened] = useState<BlockCard | null>(null);
  const [splitting, setSplitting] = useState<{ card: BlockCard; lesson: MasterLesson; change: LessonChange } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  /*
   * What a dialog of the kit hands on to once it has closed: the lesson
   * editor from a card's Ändra, the page's drop from the split question. Run
   * from its onCloseAutoFocus with focus put back on the card or the lesson
   * on the grid first, so the next dialog takes that as the place to give
   * focus back to; opened while the first was still closing it took a button
   * inside it, and a keyboard user ended on <body>.
   */
  const handOff = useRef<{ focus: string; run: () => void } | null>(null);
  const afterClose = (event: Event) => {
    const next = handOff.current;
    handOff.current = null;
    if (!next) return;
    const target = onGrid(next.focus);
    if (target) {
      event.preventDefault();
      target.focus();
    }
    next.run();
  };
  /*
   * A card moved with the keyboard whose lessons stand on another card after
   * the move — it took in a lesson of the block, and the card took that
   * lesson's lower id — or a lesson apart that a move put on a card: the
   * grid follows the id it moved (timetable-grid.tsx, refocusRef), which is
   * gone. This follows a lesson of it to whatever card it is on now, on the
   * same terms: only while focus is lost, and for ten seconds.
   */
  const follow = useRef<{ lessonId: string; until: number; within?: Element | null } | null>(null);

  const names = useMemo(() => new Map((blocks ?? []).map((block) => [block.id, block.name])), [blocks]);
  // A term split's two periods, either way round: the block on the other's
  // times, which a card move takes along and Lås blocket locks with it.
  const linked = useMemo(() => {
    const pairs = new Map<string, string>();
    for (const block of blocks ?? []) {
      if (!block.sameTimesAsBlockId) continue;
      pairs.set(block.id, block.sameTimesAsBlockId);
      pairs.set(block.sameTimesAsBlockId, block.id);
    }
    return pairs;
  }, [blocks]);
  // A string, so the cards change with its text and not with the translator.
  const unnamed = t("unnamed");
  const { cards, cardOf, apart, byBlock, together } = useMemo(
    () => cardsOf(lessons, requirements, names, unnamed, linked),
    [lessons, requirements, names, unnamed, linked],
  );

  // The writes the kit and the dialogs share. They read the page's actions
  // through the ref, so they do not change when the page re-renders.
  const writes = useMemo(() => {
    const invalidate = () => {
      for (const key of ["masterLessons", "calendarLessons", "teacherLessons"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    };
    const patchCard = (body: Record<string, unknown>) =>
      api.patch<SavedWrite>("/api/v1/master-lessons/block-card", body).finally(invalidate);
    /** The lock a card's move put on its block, taken off again for exactly the lessons it locked (lockBlock). */
    const unlockMoved = (blockId: string, lessonIds: string[]) =>
      api.patch("/api/v1/master-lessons/block-lock", { blockId, isLocked: false, lessonIds }).finally(invalidate);

    const moveCard = async (card: BlockCard, change: LessonChange) => {
      const lessonIds = card.lessons.map((lesson) => lesson.id);
      const lead = card.lessons[0]!;
      const to = {
        lessonIds,
        dayOfWeek: change.dayOfWeek,
        startTime: hhmm(change.startMinutes),
        endTime: hhmm(change.endMinutes),
      };
      const from = { lessonIds, dayOfWeek: lead.dayOfWeek, startTime: clock(lead.startTime), endTime: clock(lead.endTime) };
      try {
        // What the card took in where it landed, and the other term's card
        // it took along: its undo leaves the one and takes back the other.
        const moved = await acts.current.guard(() =>
          acts.current.history.write(async (push) => {
            let result = await patchCard(to);
            push({
              label: "block-move",
              meta: { what: "block-move", name: card.name, dayOfWeek: to.dayOfWeek, startTime: to.startTime, endTime: to.endTime },
              undo: async () => {
                // Låset vid en flytt (E4): the gateway locks the block the card was moved in, and the way back moves nothing it did not move, so the lock is
                // taken off here, by the lessons the move locked, once the card is back where it stood.
                const locked = result.lockedLessonIds ?? [];
                const back = await patchCard(moveBackOf(from, result));
                if (locked.length > 0) await unlockMoved(card.blockId, locked);
                return back;
              },
              redo: async () => {
                result = await patchCard(to);
                return result;
              },
            });
            return result;
          }),
        );
        acts.current.announce(moved, lockNoteOf(card.blockId, moved));
      } catch (error) {
        acts.current.showError(error);
      }
    };

    /**
     * The card in a period (E6-5): the gateway cuts every lesson of the card at the period's weeks and writes the move on those parts as a card move, in one transaction. Its Ångra moves them back and puts the
     * parts together, all or nothing; the redo cuts again, with new parts.
     */
    const splitCard = async (card: BlockCard, change: LessonChange, period: { from: string; to: string }, focused: { within: Element | null } | null) => {
      const body = {
        lessonIds: card.lessons.map((lesson) => lesson.id),
        from: period.from,
        to: period.to,
        dayOfWeek: change.dayOfWeek,
        startTime: hhmm(change.startMinutes),
        endTime: hhmm(change.endMinutes),
      };
      const send = () =>
        api
          .post<SplitCardWrite>("/api/v1/master-lessons/block-card/split", body)
          .then((result) => {
            // The card on the grid is the parts' now, under a new id: a keyboard move follows a part of it there.
            if (focused) follow.current = { lessonId: result.lessons[0]!.id, until: Date.now() + 10_000, within: focused.within };
            return result;
          })
          .finally(() => {
            invalidate();
            void queryClient.invalidateQueries({ queryKey: ["boardTray"] });
          });
      try {
        const moved = await acts.current.guard(() =>
          acts.current.history.write(async (push) => {
            let result = await send();
            push({
              label: "block-split",
              meta: { what: "block-split", name: card.name, from: period.from, to: period.to },
              refusedUndo: finalForCard,
              undo: () => api.post<SavedWrite>("/api/v1/master-lessons/block-card/merge", result.undo).finally(invalidate),
              redo: async () => {
                result = await send();
                return result;
              },
            });
            return result;
          }),
        );
        // A period is said by the Monday it starts and the Friday it ends.
        const day = (iso: string, offset: number) =>
          new Intl.DateTimeFormat(say.current.locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(Date.parse(`${iso}T00:00:00.000Z`) + offset * 86_400_000));
        acts.current.announce(moved, lockNoteOf(card.blockId, moved), say.current.t("savedPeriod", { name: card.name, from: day(period.from, 0), to: day(period.to, 4) }));
      } catch (error) {
        acts.current.showError(error);
      }
    };

    /** Låset vid en flytt (E4): the card's move locked the block, said in sight, and the button takes exactly those lessons' lock off (lockBlock). */
    const lockNoteOf = (blockId: string, result: SavedWrite): LockedNote | undefined => {
      const lessonIds = result.lockedLessonIds;
      if (!result.lockedByMove || !lessonIds || lessonIds.length === 0) return undefined;
      return {
        text: say.current.t("lockedByMoveNote", { count: lessonIds.length }),
        unlock: say.current.t("lockedByMoveUnlock"),
        onUnlock: () =>
          void api
            .patch("/api/v1/master-lessons/block-lock", { blockId, isLocked: false, lessonIds })
            .then(() => toast.success(say.current.t("lockedByMoveUnlocked", { count: lessonIds.length })), acts.current.showError)
            .finally(() => void queryClient.invalidateQueries({ queryKey: ["masterLessons"] })),
      };
    };

    /** A save that split a block: its sentence, and the way back with the block. */
    const announce: BlockKit["announce"] = (before, result) => {
      if (!result.warnings?.some((warning) => warning.code === "BLOCK_SPLIT")) return false;
      toast.warning(acts.current.title(result), {
        description: warningSentences(say.current.tEngine, (count) => say.current.tCommon("andMore", { count }), result.warnings).join(" "),
        duration: 12_000,
        action: {
          label: say.current.t("moveBack"),
          onClick: () => {
            const moved = { ...before, ...result } as MasterLesson;
            void acts.current
              .update(moved, {
                dayOfWeek: before.dayOfWeek,
                startTime: clock(before.startTime),
                endTime: clock(before.endTime),
                recurrence: before.recurrence,
                startDate: before.startDate,
                endDate: before.endDate,
              })
              .then((back) => announce(moved, back) || acts.current.announce(back))
              .catch(acts.current.showError);
          },
        },
      });
      return true;
    };

    return { moveCard, splitCard, announce };
  }, [queryClient]);

  const kit = useMemo<BlockKit>(
    () => ({
      grid: (shown, toGrid) => {
        const visible = new Set(shown.map((lesson) => lesson.id));
        const drawn = new Set<string>();
        const out: TimetableLesson[] = [];
        for (const lesson of shown) {
          const card = cardOf.get(lesson.id);
          // A card shows while two of its lessons do, or its only one.
          const showing = card ? card.lessons.filter((member) => visible.has(member.id)).length : 0;
          if (card && showing >= Math.min(2, card.lessons.length)) {
            if (drawn.has(card.id)) continue;
            drawn.add(card.id);
            // Every member, not only those the filter shows: a drag of the
            // card moves them all, so the card names them all.
            const parts = card.lessons.map(toGrid);
            out.push({
              ...parts[0]!,
              id: card.id,
              title: card.name,
              // Each member as the page writes a lesson: its group and its teacher.
              subtitle: parts.map((part) => part.subtitle).filter(Boolean).join("; "),
              room: [...new Set(parts.map((part) => part.room).filter(Boolean))].join(", ") || undefined,
              locked: parts.every((part) => part.locked),
              conflicted: parts.some((part) => part.conflicted),
              // What each member that clashes clashes with, in words: the spread above would give the first member's note alone, which is
              // none for a block whose second lesson is the one that clashes, and the card then says "Krock" and no more.
              conflictNote: [...new Set(parts.filter((part) => part.conflicted).map((part) => part.conflictNote).filter(Boolean))].join(" ") || undefined,
              // An exemption is a lesson's (E1b): the card carries the mark of EVERY member that has one, with that member's own words and its
              // subject in front, so that the card names the member the words are about and not the first member's alone.
              mark: [...new Set(parts.map((part) => part.mark).filter(Boolean))].join(" ") || undefined,
              markLabel:
                parts
                  .filter((part) => part.mark)
                  // The member by its subject, and by its group too when another member of the card has the same subject (two language groups of one block): "Franska: ..." would not say which.
                  .map((part) => `${parts.filter((other) => other.title === part.title).length > 1 ? `${part.title} ${(part.subtitle ?? "").split(" · ")[0]}`.trim() : part.title}: ${part.markLabel ?? part.mark}`)
                  .join(" ") || undefined,
              remoteEditor: parts.find((part) => part.remoteEditor)?.remoteEditor,
              recurrenceNote: [parts[0]!.recurrenceNote, card.complete ? null : say.current.t("split")]
                .filter(Boolean)
                .join(" · ") || undefined,
              pupilTimeNote: undefined,
              share: undefined,
              shareLabel: undefined,
              blockCard: true,
            });
            continue;
          }
          // A member shown alone (a filter, a board) or standing apart: its
          // block's name under it, and whether the block is split.
          const base = toGrid(lesson);
          const block = card?.name ?? apart.get(lesson.id);
          out.push(
            block === undefined
              ? base
              : {
                  ...base,
                  recurrenceNote: [
                    base.recurrenceNote,
                    apart.has(lesson.id) || (card && !card.complete) ? say.current.t("apart", { name: block }) : block,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                },
          );
        }
        return out;
      },
      validate: (id, change, one) => {
        const card = cards.get(id);
        if (!card) return one(id, change);
        const ids = new Set(card.lessons.map((lesson) => lesson.id));
        return card.lessons.every((lesson) => one(lesson.id, change, ids));
      },
      move: (id, change) => {
        const card = cards.get(id);
        const focused = focusedOn(id);
        if (card) {
          if (focused) follow.current = { lessonId: card.lessons[0]!.id, until: Date.now() + 10_000, within: focused.within };
          acts.current.drop(card.lessons, change, () => void writes.moveCard(card, change), card.name);
          return true;
        }
        if (focused && apart.has(id)) follow.current = { lessonId: id, until: Date.now() + 10_000, within: focused.within };
        const own = cardOf.get(id);
        const lesson = own?.lessons.find((member) => member.id === id);
        if (!own || !lesson) return false;
        setSplitting({ card: own, lesson, change });
        return true;
      },
      moveInPeriod: (id, change, period) => {
        const card = cards.get(id);
        if (!card) return false;
        const focused = focusedOn(id);
        acts.current.drop(card.lessons, change, () => void writes.splitCard(card, change, period, focused), card.name);
        return true;
      },
      open: (id) => {
        const card = cards.get(id);
        if (!card) return false;
        setOpened(card);
        return true;
      },
      cardIdOf: (lessonId) => cardOf.get(lessonId)?.id,
      wholeBlockOf: (lessonId) => together.get(lessonId),
      lessonIdsOf: (id, whole) => {
        const card = cards.get(id);
        if (!card) return undefined;
        if (!whole) return card.lessons.map((lesson) => lesson.id);
        // The whole block is locked with the block on its times, as Lås
        // blocket locks them: the generation refuses the pair partly locked.
        const other = linked.get(card.blockId);
        return [...(byBlock.get(card.blockId) ?? card.lessons), ...(other ? (byBlock.get(other) ?? []) : [])].map(
          (lesson) => lesson.id,
        );
      },
      refuse: (id, tray) => {
        const card = cards.get(id);
        if (!card) return false;
        toast.error(say.current.t(tray ? "refusedTray" : "refusedSlot", { name: card.name }));
        return true;
      },
      announce: writes.announce,
    }),
    [cards, cardOf, apart, byBlock, together, linked, writes],
  );
  // The block's placed lessons, which Lås blocket acts on: its label is theirs, not the card's.
  const blockLocked = opened ? (byBlock.get(opened.blockId) ?? opened.lessons).every((lesson) => lesson.isLocked) : false;

  useEffect(() => {
    const pending = follow.current;
    if (!pending) return;
    if (Date.now() > pending.until) {
      follow.current = null;
      return;
    }
    const button = onGrid(cardOf.get(pending.lessonId)?.id ?? pending.lessonId, pending.within?.isConnected ? pending.within : undefined);
    if (!button || button === document.activeElement) return;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      button.focus();
      follow.current = null;
    }
  });
  useEffect(() => {
    onKit(kit);
  }, [kit, onKit]);
  useEffect(() => () => onKit(null), [onKit]);

  const lock = async (card: BlockCard, isLocked: boolean) => {
    setBusy(true);
    try {
      const patchLock = (body: Record<string, unknown>) =>
        api
          .patch<{ blockId: string; isLocked: boolean; lessonIds: string[]; parked: number }>(
            "/api/v1/master-lessons/block-lock",
            body,
          )
          .finally(() => void queryClient.invalidateQueries({ queryKey: ["masterLessons"] }));
      const result = await actions.history.write(async (push) => {
        const answer = await patchLock({ blockId: card.blockId, isLocked });
        const { lessonIds } = answer;
        if (lessonIds.length > 0) {
          push({
            label: "block-lock",
            meta: { what: "block-lock", name: card.name, locked: isLocked },
            undo: async () => void (await patchLock({ blockId: card.blockId, isLocked: !isLocked, lessonIds })),
            redo: async () => void (await patchLock({ blockId: card.blockId, isLocked, lessonIds })),
          });
        }
        return answer;
      });
      const { lessonIds } = result;
      const done = t(isLocked ? "locked" : "unlocked", { name: card.name, count: lessonIds.length });
      // A lesson on the tray takes no lock, and the generation refuses the
      // block while one is there (lockBlock): said with the lock.
      if (isLocked && result.parked > 0) {
        toast.warning(done, { description: t("lockedParked", { parked: result.parked }), duration: 12_000 });
      } else {
        toast.success(done);
      }
      setOpened(null);
    } catch (error) {
      actions.showError(error);
    } finally {
      setBusy(false);
    }
  };

  const others = splitting
    ? splitting.card.lessons.filter((member) => member.id !== splitting.lesson.id).map(actions.name)
    : [];
  const lead = opened?.lessons[0];
  const pairedWith = opened ? linked.get(opened.blockId) : undefined;

  return (
    <>
      <Dialog open={opened !== null} onOpenChange={(next) => !next && !busy && setOpened(null)}>
        {/* Closed by its own X or Escape, as the app's dialogs are: a second
            "Stäng" in the footer read twice to a screen reader. */}
        <DialogContent className="max-w-lg" closeDisabled={busy} onCloseAutoFocus={afterClose}>
          <DialogHeader>
            <DialogTitle>{opened?.name ?? ""}</DialogTitle>
            <DialogDescription>
              {lead
                ? t(pairedWith ? "cardBodyLinked" : "cardBody", {
                    day: tDays(String(lead.dayOfWeek)),
                    start: clock(lead.startTime),
                    end: clock(lead.endTime),
                    other: pairedWith ? (names.get(pairedWith) ?? unnamed) : "",
                  })
                : ""}
            </DialogDescription>
          </DialogHeader>
          {opened ? (
            <div className="space-y-3">
              <ul className="divide-y rounded-md border">
                {opened.lessons.map((lesson) => (
                  <li key={lesson.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span>{actions.name(lesson)}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={t("editMemberNamed", { lesson: actions.name(lesson) })}
                      data-writes="SCHEMALAGGNING DRIFT"
                      onClick={() => {
                        handOff.current = { focus: opened.id, run: () => actions.openEditor(lesson.id) };
                        setOpened(null);
                      }}
                    >
                      {t("editMember")}
                    </Button>
                  </li>
                ))}
              </ul>
              {/* Where the block can stand (E3): a block cannot be dragged on a phone, and this is the way to move it without. A time here is
                  one the gateway's judge has let through for the whole block, so it is moved as the card is, and asked no more. */}
              <PossibleTimesChoices
                lessonId={opened.lessons[0]!.id}
                writes="SCHEMALAGGNING DRIFT"
                onChoose={(option) => {
                  const change = { dayOfWeek: option.dayOfWeek, startMinutes: option.startMinutes, endMinutes: option.endMinutes };
                  handOff.current = { focus: opened.id, run: () => void kit.move(opened.id, change) };
                  setOpened(null);
                }}
              />
              {opened.complete ? null : <p className="text-sm text-foreground">{t("splitNote")}</p>}
              <p className="text-sm text-foreground">{t("lockHint")}</p>
            </div>
          ) : null}
          <DialogFooter>
            {opened ? (
              <Button
                disabled={busy}
                onClick={() => void lock(opened, !blockLocked)}
                data-writes="SCHEMALAGGNING DRIFT"
              >
                {blockLocked ? t("unlock") : t("lock")}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={splitting !== null} onOpenChange={(next) => !next && setSplitting(null)}>
        <DialogContent className="max-w-md" onCloseAutoFocus={afterClose}>
          <DialogHeader>
            <DialogTitle>{t("splitTitle", { name: splitting?.card.name ?? "" })}</DialogTitle>
            <DialogDescription>
              {splitting
                ? t("splitBody", { lesson: actions.name(splitting.lesson), others: others.join(", ") })
                : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSplitting(null)}>
              {tCommon("cancel")}
            </Button>
            <Button
              variant="outline"
              data-writes="SCHEMALAGGNING DRIFT"
              onClick={() => {
                if (!splitting) return;
                const { lesson, change } = splitting;
                // The page's own drop: its classes asked, its save said.
                handOff.current = { focus: lesson.id, run: () => actions.drop([lesson], change) };
                setSplitting(null);
              }}
            >
              {t("moveOne")}
            </Button>
            <Button
              data-writes="SCHEMALAGGNING DRIFT"
              onClick={() => {
                if (!splitting) return;
                const { card, lesson, change } = splitting;
                // The slot was checked for the one lesson; the card is checked
                // as a card's drop is, every member beside the rest of the day.
                handOff.current = {
                  focus: lesson.id,
                  run: () =>
                    kit.validate(card.id, change, actions.validate) ? kit.move(card.id, change) : kit.refuse(card.id, false),
                };
                setSplitting(null);
              }}
            >
              {t("moveBlock")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
