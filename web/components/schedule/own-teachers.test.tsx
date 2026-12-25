import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OwnTeachers } from "@/components/schedule/own-teachers";
import type { OwnTeacher } from "@/lib/week-check";

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`,
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(() => cleanup());

const ownTeacher: OwnTeacher = {
  needed: 1,
  teachers: [
    {
      posts: [
        { id: "a1", name: "Spanska för SpA", needsOwn: false, otherYear: false },
        { id: "b2", name: "Spanska för SpB", needsOwn: true, otherYear: true },
      ],
    },
    { posts: [{ id: "c3", name: "Tyska för TyA", needsOwn: true, otherYear: true }] },
  ],
};

describe("OwnTeachers", () => {
  it("says the count for the year, lists one line per teacher with a link to each post and why it is listed, and marks only the ones that need another teacher", () => {
    render(<OwnTeachers year={9} ownTeacher={ownTeacher} academicYearId="y1" />);
    expect(screen.getByText("ownTeachers.summary(9|1)")).toBeInTheDocument();
    const [line, alone] = screen.getAllByRole("listitem", { hidden: true });
    expect(within(line!).getByRole("link", { name: "Spanska för SpA", hidden: true })).toHaveAttribute("href", "/admin/requirements?post=a1&year=y1");
    expect(within(line!).getByRole("link", { name: "Spanska för SpB", hidden: true })).toHaveAttribute("href", "/admin/requirements?post=b2&year=y1");
    expect(line!.textContent).toBe("Spanska för SpA (ownTeachers.sameYear), Spanska för SpB (ownTeachers.needsOwn; ownTeachers.bothYears)");
    expect(alone!.textContent).toBe("Tyska för TyA (ownTeachers.needsOwn; ownTeachers.otherYear)");
  });

  it("sets a marked post in semibold, and no other", () => {
    render(<OwnTeachers year={9} ownTeacher={ownTeacher} />);
    const weight = (name: string) => screen.getByRole("link", { name, hidden: true }).classList.contains("font-semibold");
    expect(["Spanska för SpA", "Spanska för SpB", "Tyska för TyA"].map(weight)).toEqual([false, true, true]);
  });

  it("promises nothing: it says that the week need not be placed after it, and names no teacher", () => {
    render(<OwnTeachers year={null} ownTeacher={ownTeacher} />);
    expect(screen.getByText("ownTeachers.noPromise")).toBeInTheDocument();
    expect(screen.getByText("ownTeachers.summary(any|1)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Spanska för SpA", hidden: true })).toHaveAttribute("href", "/admin/requirements?post=a1");
  });
});
