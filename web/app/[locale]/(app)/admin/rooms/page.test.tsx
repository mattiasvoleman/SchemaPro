import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import RoomsPage from "./page";

/**
 * What this file guards: WHERE A ROOM IS.
 *
 * Building and floor change nothing on this page; they change what the room
 * optimisation counts as a walk, a week later and on another page. A form
 * that drops them, or sends an empty floor as 0, looks exactly like one that
 * works — and floor 0 is a real floor, so the second mistake would count a
 * climb from every unplaced room to every room upstairs.
 */

const createMock = vi.fn();
const updateMock = vi.fn();

const state = vi.hoisted(() => ({
  rooms: [] as unknown[],
  sites: { sites: [] as { id: string; name: string; roomCount: number }[], travelTimes: [], roomsWithoutSite: 0 },
}));

vi.mock("@/lib/queries", () => ({
  useRooms: () => ({ data: state.rooms, isLoading: false }),
  useRoomTypes: () => ({ data: [] }),
  useCrudMutations: () => ({
    create: { mutateAsync: createMock, isPending: false },
    update: { mutateAsync: updateMock, isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

// The school's skolområden: the card is tested on its own (sites-card.test.tsx);
// here they are what the room dialog offers and the Plats column names.
vi.mock("./use-sites", () => ({
  SITES_KEY: ["sites"],
  useSites: () => ({ data: state.sites }),
}));
vi.mock("./sites-card", () => ({ SitesCard: () => null }));
vi.mock("./sharing-card", () => ({ SharingCard: () => null }));

// The CSV buttons bring the import machinery and its own queries; neither has
// anything to do with where a room is.
vi.mock("@/components/import/csv-import-dialog", () => ({ CsvImportDialog: () => null }));
vi.mock("@/components/import/csv-export-button", () => ({ CsvExportButton: () => null }));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join("|")})` : key,
}));

const room = (id: string, name: string, building: string | null, floor: number | null, siteId: string | null = null) => ({
  id,
  name,
  code: null,
  capacity: 30,
  roomTypeId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  requiresApproval: false,
  building,
  floor,
  siteId,
});

beforeEach(() => {
  createMock.mockReset().mockResolvedValue({});
  updateMock.mockReset().mockResolvedValue({});
  state.rooms = [];
  state.sites = { sites: [], travelTimes: [], roomsWithoutSite: 0 };
});

/**
 * The Plats cell of the row naming the room — found by the first cell's text,
 * because a regex word boundary does not see the end of "Entré".
 */
const placeOf = (name: string) => {
  const row = screen
    .getAllByRole("row")
    .find((candidate) => within(candidate).queryAllByRole("cell")[0]?.textContent === name)!;
  const cells = within(row).getAllByRole("cell");
  return cells[cells.length - 2]!.textContent;
};

describe("the Plats column", () => {
  it("says building and floor, either one, or that it does not know", () => {
    state.rooms = [
      room("r-1", "Sal 1", "Hus A", 2),
      room("r-2", "Sal 2", null, 1),
      room("r-3", "Sal 3", "Hus B", null),
      room("r-4", "Sal 4", null, null),
    ];
    render(<RoomsPage />);

    expect(screen.getByRole("columnheader", { name: "placeColumn" })).toBeInTheDocument();
    expect(placeOf("Sal 1")).toBe("Hus A · floorShort(2)");
    expect(placeOf("Sal 2")).toBe("floorShort(1)");
    expect(placeOf("Sal 3")).toBe("Hus B");
    expect(placeOf("Sal 4")).toBe("—");
  });

  it("shows a ground floor numbered 0 as a floor", () => {
    state.rooms = [room("r-1", "Entré", null, 0)];
    render(<RoomsPage />);

    expect(placeOf("Entré")).toBe("floorShort(0)");
  });
});

describe("the Byggnad and Våning fields", () => {
  it("sends both with a new room", async () => {
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);

    await user.type(screen.getByLabelText("name"), "Sal 10");
    await user.type(screen.getByLabelText("building (optional)"), "  Hus A ");
    await user.type(screen.getByLabelText("floor (optional)"), "2");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Sal 10", building: "Hus A", floor: 2 }),
    );
  });

  it("sends empty fields as null, never as 0 or an empty name", async () => {
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);

    await user.type(screen.getByLabelText("name"), "Sal 10");
    await user.type(screen.getByLabelText("building (optional)"), "   ");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ building: null, floor: null }),
    );
  });

  it("opens an edit on the room's own place, and clearing it sends null", async () => {
    state.rooms = [room("r-1", "Sal 1", "Hus A", 2)];
    const user = userEvent.setup();
    render(<RoomsPage />);
    // Named after the room it edits, as every row action is (2026-10-11).
    await user.click(screen.getByRole("button", { name: "editNamed(Sal 1)" }));

    const building = screen.getByLabelText("building (optional)");
    const floor = screen.getByLabelText("floor (optional)");
    expect(building).toHaveValue("Hus A");
    expect(floor).toHaveValue(2);

    await user.clear(building);
    await user.clear(floor);
    await user.click(screen.getByRole("button", { name: "save" }));

    // Sent as null rather than left out: an absent key keeps the old place.
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "r-1", building: null, floor: null }),
    );
  });

  it("will not save a floor the database would refuse", async () => {
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);

    await user.type(screen.getByLabelText("name"), "Tornet");
    await user.type(screen.getByLabelText("floor (optional)"), "51");

    expect(screen.getByText("floorInvalid")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();

    await user.clear(screen.getByLabelText("floor (optional)"));
    await user.type(screen.getByLabelText("floor (optional)"), "-5");
    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
  });
});

describe("Läsbehörighet: the controls that write are marked with planering", () => {
  // The (app) layout's readOnlyStyle hides [data-writes~="PLANERING"] from a
  // profile that does not write it; the rooms controller's @Area.
  const writes = (element: HTMLElement) => element.closest("[data-writes]")?.getAttribute("data-writes");

  it("marks Lägg till, Importera and each row's actions", () => {
    state.rooms = [room("r-1", "Sal 1", null, null)];
    render(<RoomsPage />);
    expect(screen.getByRole("button", { name: "addRoom" })).toHaveAttribute("data-writes", "PLANERING");
    expect(screen.getByRole("button", { name: "button" })).toHaveAttribute("data-writes", "PLANERING");
    expect(writes(screen.getByRole("button", { name: "editNamed(Sal 1)" }))).toBe("PLANERING");
    expect(writes(screen.getByRole("button", { name: "deleteNamed(Sal 1)" }))).toBe("PLANERING");
  });

  it("marks the empty state's Lägg till as well as the header's", () => {
    render(<RoomsPage />);
    const adds = screen.getAllByRole("button", { name: "addRoom" });
    expect(adds).toHaveLength(2);
    for (const add of adds) expect(add).toHaveAttribute("data-writes", "PLANERING");
  });
});

describe("Placeringsregler: Kan delas av flera grupper samtidigt", () => {
  const shared = () => screen.getByRole("checkbox", { name: "room.canBeShared" });

  it("offers an unticked box with its explanation, and sends nothing for a new room", async () => {
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);

    expect(shared()).not.toBeChecked();
    expect(shared()).toHaveAccessibleDescription("room.hint");

    await user.type(screen.getByLabelText("name"), "Sal 10");
    await user.click(screen.getByRole("button", { name: "save" }));

    // False is what the column holds; the key is left out so the save still
    // works against an API from before the rule (it refuses unknown keys).
    expect(createMock.mock.calls[0]![0]).not.toHaveProperty("canBeShared");
  });

  it("sends true once ticked, with a capacity to share within", async () => {
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);

    await user.type(screen.getByLabelText("name"), "Idrottshallen");
    await user.type(screen.getByLabelText("capacity"), "60");
    await user.click(shared());
    expect(screen.queryByText("room.needsCapacity")).toBeNull();
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ name: "Idrottshallen", capacity: 60, canBeShared: true }));
  });

  it("says a shared room needs a capacity, without refusing the save", async () => {
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);

    await user.type(screen.getByLabelText("name"), "Aulan");
    await user.click(shared());

    const warning = screen.getByText("room.needsCapacity");
    expect(shared().getAttribute("aria-describedby")).toContain(warning.id);
    // The capacity is the room's own business and may follow; the rule says so
    // in the Generera refusal. The box is a marking, not a gate.
    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();

    await user.type(screen.getByLabelText("capacity"), "40");
    expect(screen.queryByText("room.needsCapacity")).toBeNull();
  });

  it("opens on the stored marking and sends false once it is cleared", async () => {
    state.rooms = [{ ...room("r-1", "Sal 1", "Hus A", 2), canBeShared: true }];
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Sal 1)" }));

    expect(shared()).toBeChecked();
    await user.click(shared());
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: "r-1", canBeShared: false }));
  });

  it("saves an unrelated edit of a shared room without touching the marking", async () => {
    state.rooms = [{ ...room("r-1", "Sal 1", "Hus A", 2), canBeShared: true }];
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Sal 1)" }));
    await user.type(screen.getByLabelText("name"), "!");
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(updateMock.mock.calls[0]![0]).not.toHaveProperty("canBeShared");
  });
});

describe("the Skolområde field (Skolområden och restid)", () => {
  const SITES = [
    { id: "site-n", name: "Norra", roomCount: 1 },
    { id: "site-s", name: "Södra", roomCount: 0 },
  ];

  it("names the room's site first in Plats", () => {
    state.sites = { sites: SITES, travelTimes: [], roomsWithoutSite: 1 };
    state.rooms = [room("r-1", "Sal 1", "Hus A", 2, "site-n"), room("r-2", "Sal 2", null, null)];
    render(<RoomsPage />);

    expect(placeOf("Sal 1")).toBe("Norra · Hus A · floorShort(2)");
    expect(placeOf("Sal 2")).toBe("—");
  });

  it("is offered once the school has a site, and keeps the room's own on save", async () => {
    state.sites = { sites: SITES, travelTimes: [], roomsWithoutSite: 0 };
    state.rooms = [room("r-1", "Sal 1", "Hus A", 2, "site-n")];
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getByRole("button", { name: "editNamed(Sal 1)" }));

    expect(screen.getByLabelText("site")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ id: "r-1", siteId: "site-n" }));
  });

  it("is not there at a school with no site, which writes the room it always did", async () => {
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);

    expect(screen.queryByLabelText("site")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("name"), "Sal 10");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(createMock.mock.calls[0]![0]).not.toHaveProperty("siteId");
  });
});

describe("a save the gateway's validation refuses", () => {
  const refuse = (...problems: string[]) =>
    createMock.mockRejectedValue(new ApiError(400, "One or more fields failed validation.", undefined, undefined, problems, "POST"));

  it("draws each sentence at the field that holds the property it names, and leaves the others as they were", async () => {
    refuse("name should not be empty", "capacity must not be greater than 10000");
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);
    await user.type(screen.getByLabelText("name"), "Sal 10");
    await user.click(screen.getByRole("button", { name: "save" }));

    // The test's translator echoes the key: the capacity's sentence is validationMax with its limit.
    expect(await screen.findByText("ValidationMax(10000).")).toBeInTheDocument();
    expect(screen.getByLabelText("capacity")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("code (optional)")).not.toHaveAttribute("aria-invalid");
  });

  it("forgets it when the dialog is opened again", async () => {
    refuse("name should not be empty");
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);
    await user.type(screen.getByLabelText("name"), "Sal 10");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("ValidationEmpty().")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "cancel" }));
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);
    expect(screen.queryByText("ValidationEmpty().")).not.toBeInTheDocument();
    expect(screen.getByLabelText("name")).not.toHaveAttribute("aria-invalid");
  });

  it("takes back the sentence at the field the reader changed, and no other: one corrected field is not left marked until the next save, and one not touched stays (g427 L-2)", async () => {
    refuse("name should not be empty", "capacity must not be greater than 10000");
    const user = userEvent.setup();
    render(<RoomsPage />);
    await user.click(screen.getAllByRole("button", { name: "addRoom" })[0]!);
    await user.type(screen.getByLabelText("name"), "Sal 10");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("ValidationEmpty().")).toBeInTheDocument();
    expect(await screen.findByText("ValidationMax(10000).")).toBeInTheDocument();
    await user.type(screen.getByLabelText("name"), "x");
    expect(screen.queryByText("ValidationEmpty().")).not.toBeInTheDocument();
    expect(screen.getByLabelText("name")).not.toHaveAttribute("aria-invalid");
    // The capacity was not touched: the gateway still refuses it, and it is still said.
    expect(screen.getByText("ValidationMax(10000).")).toBeInTheDocument();
    expect(screen.getByLabelText("capacity")).toHaveAttribute("aria-invalid", "true");
    // Changing it takes its own sentence back.
    await user.type(screen.getByLabelText("capacity"), "0");
    expect(screen.queryByText("ValidationMax(10000).")).not.toBeInTheDocument();
    expect(screen.getByLabelText("capacity")).not.toHaveAttribute("aria-invalid");
  });
});
