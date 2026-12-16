"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { brickSubject, type TrayBrick } from "@/lib/board-tray";
import { clockOf, type SwapProposal, type SwapSuggestion } from "@/lib/swaps";
import { Button } from "@/components/ui/button";

/*
 * I VÄGEN, THE WHOLE CHAIN (E19).
 *
 * Under a brick the fill left, "I vägen" names the lessons that hold each of the two times that the fewest hold: the first link. What has to move is a chain:
 * the lesson in the way goes somewhere, and what stands there goes somewhere else, up to three levels. This asks Gör plats (POST /swaps/suggest with `makeRoom`, the
 * same question the tray's form asks for a brick) for that time and says its first proposal as the chain it is: each lesson that moves, from where to where, on
 * which level, and where the brick is laid. When there is no chain it says why, in the sentences Gör plats has for it. Nothing is written: the chain is laid
 * from Att lägga (Gör plats for the time) and not from here.
 *
 * Closed until pressed, and asked only then: each question reads the whole year.
 */

const DEPTH = 3;

/** The most levels a chain is said to have, which is what the question is asked with. */
export const CHAIN_DEPTH = DEPTH;

interface Slot {
  dayOfWeek: number;
  startMinutes: number;
}

/**
 * `roomName` names a room by its id in the page's own names (the swap lists' own, `SwapNames.roomName`): the rooms the chain changes and the room the brick is laid in (g765 F9, E20). A
 * page that cannot name a room says "byter sal" of a change, and says "utan sal" of a brick only when the proposal gives it no room: one laid in a room the page cannot name is said as laid.
 */
export function FillChain({ yearId, revision, brick, time, roomName }: { yearId: string; revision: number; brick: TrayBrick; time: Slot; roomName?: (roomId: string) => string | null | undefined }) {
  const t = useTranslations("fillChain");
  const tSwaps = useTranslations("swaps");
  const tDays = useTranslations("days");
  const [opened, setOpened] = useState(false);
  const when = `${tDays(String(time.dayOfWeek))} ${clockOf(time.startMinutes)}`;
  const answer = useQuery({
    queryKey: ["fillChain", yearId, revision, brick.partKey, brick.nth, time.dayOfWeek, time.startMinutes],
    queryFn: ({ signal }) =>
      api.post<SwapSuggestion>(
        "/api/v1/swaps/suggest",
        { brick: brickSubject(brick, yearId), limit: 1, makeRoom: { dayOfWeek: time.dayOfWeek, startTime: clockOf(time.startMinutes), depth: DEPTH, otherRooms: true } },
        signal,
      ),
    staleTime: 30_000,
    retry: false,
    enabled: opened,
  });
  const found = answer.data && Array.isArray(answer.data.proposals) ? answer.data : null;
  const proposal: SwapProposal | undefined = found?.proposals[0];

  const slotLabel = (slot: { dayOfWeek: number; startMinutes: number; endMinutes: number }) => `${tDays(String(slot.dayOfWeek))} ${clockOf(slot.startMinutes)}–${clockOf(slot.endMinutes)}`;
  const labelOf = (lessonId: string) => {
    const lesson = proposal?.lessons.find((entry) => entry.id === lessonId);
    return lesson ? `${lesson.subjectName} ${lesson.groupName}` : "?";
  };
  const levelOf = (lessonId: string) => proposal?.levels?.[lessonId] ?? 1;
  /** A lesson that changes room in the chain: "sal A → B", or "byter sal" when the page cannot name them (as the swap lists say it). */
  const roomLine = (room: { from: string; to: string }) => {
    const [from, to] = [roomName?.(room.from), roomName?.(room.to)];
    return from && to ? tSwaps("roomLine", { from, to }) : tSwaps("roomChanged");
  };
  /** Where the brick is laid, and in which room: the room Gör plats gives it (the one asked with, or another), or none. */
  const layLine = (lay: NonNullable<SwapProposal["lay"]>) => {
    const to = slotLabel(lay.slot);
    if (lay.roomId === null) return tSwaps("layLineNoRoom", { to });
    const room = roomName?.(lay.roomId);
    return room ? tSwaps("layLineRoom", { to, room }) : tSwaps("layLine", { to });
  };
  const moves = proposal ? [...proposal.moves].sort((a, b) => levelOf(a.lessonId) - levelOf(b.lessonId)) : [];

  return (
    <div className="mt-0.5">
      <Button type="button" size="sm" variant="ghost" className="min-h-9 px-2 text-xs" aria-expanded={opened} onClick={() => setOpened((open) => !open)} data-fill-chain-at={`${time.dayOfWeek}-${time.startMinutes}`}>
        {opened ? t("hide", { when }) : t("show", { when })}
      </Button>
      {opened ? (
        <div className="space-y-1 pl-2 text-xs" aria-live="polite">
          {answer.isLoading ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              {t("asking")}
            </p>
          ) : null}
          {answer.isError || (answer.isSuccess && !found) ? <p className="text-muted-foreground">{t("failed")}</p> : null}
          {found && !proposal ? (
            <p className="text-muted-foreground" data-fill-chain-none={found.makeRoom?.stuck ?? "NONE"}>
              {found.makeRoom?.stuck ? tSwaps(`room.stuck.${found.makeRoom.stuck}`) : t("none", { depth: DEPTH })}
            </p>
          ) : null}
          {proposal ? (
            <>
              <p className="text-muted-foreground">{t("lead", { count: moves.length, depth: proposal.depth ?? DEPTH })}</p>
              <ol className="list-none space-y-0.5" aria-label={t("chainLabel", { when })}>
                {moves.map((move) => (
                  <li key={move.lessonId} data-fill-chain-level={levelOf(move.lessonId)}>
                    <span className="text-muted-foreground">{t("level", { level: levelOf(move.lessonId) })}</span> <span className="font-medium">{labelOf(move.lessonId)}</span>{" "}
                    {tSwaps("moveLine", { from: slotLabel(move.from), to: slotLabel(move.to) })}
                    {move.room ? (
                      <>
                        {", "}
                        <span data-fill-chain-room-change="">{roomLine(move.room)}</span>
                      </>
                    ) : null}
                  </li>
                ))}
                {proposal.lay ? (
                  <li data-fill-chain-lay="">
                    <span className="font-medium">{`${proposal.lay.subjectName} ${proposal.lay.groupName}`}</span> {layLine(proposal.lay)}
                  </li>
                ) : null}
              </ol>
              <p className="text-muted-foreground">{t("whereToApply")}</p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
