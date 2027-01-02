import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LazyReportDesk } from "./lazy-report-desk";

const chunk = vi.hoisted(() => ({ tries: 0 }));
vi.mock("./report-desk-dialog", async () => {
  chunk.tries += 1;
  if (chunk.tries === 1) throw new Error("ChunkLoadError");
  return { ReportDeskDialog: () => <p>the box</p> };
});

describe("the box that could not be fetched", () => {
  it("tells the page, and the next time it is asked for it is fetched again", async () => {
    // React says what the boundary caught.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onFailed = vi.fn();
    const desk = () => <LazyReportDesk open onOpenChange={() => undefined} today="2026-10-14" changing={null} onFailed={onFailed} />;
    const first = render(desk());
    await waitFor(() => expect(onFailed).toHaveBeenCalledTimes(1));
    first.unmount();
    const second = render(desk());
    expect(await second.findByText("the box")).toBeInTheDocument();
    expect(onFailed).toHaveBeenCalledTimes(1);
  });
});
