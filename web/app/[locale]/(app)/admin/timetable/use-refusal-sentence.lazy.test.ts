import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "use-intl";
import sv from "@/messages/sv.json";
import { ApiError } from "@/lib/api";
import { useScheduleHistory } from "@/lib/use-schedule-history";
import { useLunchEdits } from "./use-lunch-edits";
import { useUndoableEdits } from "./use-undoable-edits";

/**
 * The two hooks that tell a refused write say it with the sentence the page fetches once it is up (lib/use-api-error-text.ts). use-undoable-edits.test.ts and use-lunch-edits.test.ts replace
 * that hook by one that has the sentences from the start, so what the page does between its first draw and their arrival, and what it does the moment they have come, was held by nothing
 * but the hook's own test. Here the real hook, a translator that is the same function on every render (as next-intl's is) and the real catalogue: the sentence before, the sentence after, and
 * the toast follows the module and does not keep the one it was made with.
 */
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

const tCommon = createTranslator({ locale: "sv", messages: sv, namespace: "common" }) as never;
const echo = ((key: string) => `echo.${key}`) as never;
const general = sv.common.error;
const conflictSentence = sv.common.problemConflict;
const networkSentence = sv.common.problemNetwork;

/**
 * How long a test waits for the sentences. They are a dynamic import, and the first one in a worker transforms the module and the tables it speaks from: a few hundred milliseconds on an idle
 * machine, and more than waitFor's default second when the machine is busy (a full run of the directory beside other work; g653b reproduced it with 12 busy processes beside the run (load 25 to 45 on 8 cores): the tests that wait
 * failed in 3 runs of 4, with the hook right, and passed in 4 of 4 with the long limit). A limit that is only there to stop a hang can be long: a hook that never says the sentence still fails, after twenty seconds.
 */
const SENTENCES = { timeout: 20_000 };
vi.setConfig({ testTimeout: 40_000 });

beforeEach(() => {
  Object.values(toasts).forEach((fn) => fn.mockClear());
});

describe("a write refused on /admin/timetable (undoable edits), before and after the sentences have come", () => {
  const renderEdits = (rejectWith: unknown) => {
    const updateLesson = { mutateAsync: vi.fn().mockRejectedValue(rejectWith) };
    return renderHook(() => {
      const history = useScheduleHistory();
      return useUndoableEdits({
        t: echo,
        tCommon,
        tEngine: echo,
        updateLesson: updateLesson as never,
        createLesson: { mutateAsync: vi.fn() } as never,
        deleteLesson: { mutateAsync: vi.fn() } as never,
        history,
      });
    });
  };

  it("tells a 409 in the general words before the sentences have come, and in the catalogue's after, from the same page", async () => {
    // Fetch the module in this file first would make "before" untestable; renderHook draws once and the import resolves a tick later.
    const { result } = renderEdits(undefined);
    const conflict = new ApiError(409, "A resource with the same unique identifier already exists.");

    result.current.showError(conflict);
    expect(toasts.error).toHaveBeenLastCalledWith(`echo.editConflict: ${general}`);

    await waitFor(() => {
      toasts.error.mockClear();
      result.current.showError(conflict);
      expect(toasts.error).toHaveBeenLastCalledWith(`echo.editConflict: ${conflictSentence}`);
    }, SENTENCES);
  });

  it("tells a request that never got an answer in words once the sentences have come, and not in the general ones", async () => {
    const { result } = renderEdits(undefined);
    const gone = new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE");
    await waitFor(() => {
      toasts.error.mockClear();
      result.current.showError(gone);
      expect(toasts.error).toHaveBeenLastCalledWith(networkSentence);
    }, SENTENCES);
  });

  it("never tells a refusal in no words: whatever the sentences' state, the toast has a text", async () => {
    const { result } = renderEdits(undefined);
    result.current.showError(new ApiError(500, "boom"));
    expect(toasts.error.mock.calls[0]![0]).toBe(general);
    expect(String(toasts.error.mock.calls[0]![0]).length).toBeGreaterThan(0);
  });
});

describe("a meal refused (lunch edits), before and after the sentences have come", () => {
  it("says the general words, then the catalogue's", async () => {
    const lunchMutations = {
      create: { mutateAsync: vi.fn().mockRejectedValue(new ApiError(409, "A resource with the same unique identifier already exists.")) },
      update: { mutateAsync: vi.fn() },
      remove: { mutateAsync: vi.fn() },
    };
    const { result } = renderHook(() => {
      const history = useScheduleHistory();
      return useLunchEdits({ lunchSittings: [] as never, shownYear: { id: "y-1" } as never, lunchMutations: lunchMutations as never, tCommon, t: echo, onlyGroup: "g-1", history });
    });

    await act(async () => void (await result.current.placeLunch(3, 11 * 60 + 30)));
    expect(toasts.error).toHaveBeenLastCalledWith(general);

    await waitFor(async () => {
      toasts.error.mockClear();
      await act(async () => void (await result.current.placeLunch(3, 11 * 60 + 30)));
      expect(toasts.error).toHaveBeenLastCalledWith(conflictSentence);
    }, SENTENCES);
  });
});
