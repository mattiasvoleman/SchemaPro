import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import StudentPlacementReview from "./student-placement-review";

/** The review of a pupil file beside a following läsår: class and year per row, and the names the other year already has. */

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}(${Object.values(values).join("|")})` : key),
}));

vi.mock("@/lib/queries", () => ({
  useGroups: () => ({
    data: [
      { id: "g-6b", academicYearId: "y-1", name: "6B", kind: "CLASS" },
      { id: "g-next", academicYearId: "y-2", name: "7A", kind: "CLASS" },
    ],
  }),
  usePeople: () => ({
    data: [
      { id: "p1", role: "STUDENT", firstName: "Alma", lastName: "Berg", studentGroupId: "g-6b", isActive: true },
      // Not a question for the following year's file: a pupil placed there already, one who has left, and a teacher.
      { id: "p2", role: "STUDENT", firstName: "Nils", lastName: "Ek", studentGroupId: "g-next", isActive: true },
      { id: "p3", role: "STUDENT", firstName: "Siri", lastName: "Lund", studentGroupId: "g-6b", isActive: false },
      { id: "p4", role: "TEACHER", firstName: "Karin", lastName: "Ek", studentGroupId: "g-6b", isActive: true },
      // Written with the marks apart (NFD), as a file from another system may have it.
      { id: "p5", role: "STUDENT", firstName: "Zoë".normalize("NFD"), lastName: "Öst", studentGroupId: "g-next", isActive: true },
    ],
  }),
}));

const rows = [
  { firstName: "alma", lastName: "berg", className: "7A" },
  { firstName: "Nils", lastName: "Ek", className: null },
  { firstName: "Siri", lastName: "Lund", className: "7A" },
  { firstName: "Karin", lastName: "Ek", className: "7A" },
];

describe("StudentPlacementReview", () => {
  it("says every row's class and year, and asks about a name this year's classes already have", () => {
    render(<StudentPlacementReview rows={rows} rowNumbers={[2, 3, 4, 5]} yearName="2027/28" intoFollowing otherYear={{ id: "y-1", name: "2026/27" }} />);
    expect(screen.getByText("nextYearTitle(2027/28)")).toBeInTheDocument();
    expect(screen.getByText("sameNameTitle(1)")).toBeInTheDocument();
    expect(screen.getByText("sameName(2|alma berg|6B)")).toBeInTheDocument();
    expect(screen.getByText("placementRow(2|alma berg|7A|2027/28)")).toBeInTheDocument();
    expect(screen.getByText("placementRowNoClass(3|Nils Ek||2027/28)")).toBeInTheDocument();
  });

  it("asks about a name already placed in the following year for a file into the active one, and says nothing of a start", () => {
    render(
      <StudentPlacementReview
        rows={[...rows, { firstName: "Zoë".normalize("NFC"), lastName: "Öst", className: "6B" }]}
        rowNumbers={[2, 3, 4, 5, 6]}
        yearName="2026/27"
        intoFollowing={false}
        otherYear={{ id: "y-2", name: "2027/28" }}
      />,
    );
    expect(screen.queryByText(/nextYear/)).toBeNull();
    // Nils is placed in 2027/28; alma is this year's pupil and no question for this year's own file.
    expect(screen.getByText("sameNamePlacedTitle(2|2027/28)")).toBeInTheDocument();
    expect(screen.getByText("sameNamePlaced(3|Nils Ek|7A|2027/28)")).toBeInTheDocument();
    expect(screen.getByText(`sameNamePlaced(6|${"Zoë".normalize("NFC")} Öst|7A|2027/28)`)).toBeInTheDocument();
    expect(screen.queryByText(/^sameName\(/)).toBeNull();
    expect(screen.getByText("placementRow(2|alma berg|7A|2026/27)")).toBeInTheDocument();
  });
});
