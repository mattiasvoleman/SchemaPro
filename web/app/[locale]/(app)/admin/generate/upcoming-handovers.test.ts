import { describe, expect, it, vi } from "vitest";
import { upcomingHandovers } from "./upcoming-handovers";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", () => ({ api }));

describe("the posts that change teacher ahead, as the gateway answers them", () => {
  it("asks for the year's list and hands on its posts", async () => {
    const posts = [{ groupName: "7A", subjectName: "Matematik", from: "2027-03-01" }];
    api.get.mockResolvedValue({ posts });

    await expect(upcomingHandovers("y 1")).resolves.toEqual(posts);

    expect(api.get).toHaveBeenCalledWith("/api/v1/teacher-handovers/upcoming?academicYearId=y%201");
  });
});
