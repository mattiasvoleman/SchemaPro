"use client";

import { useCallback, useId, useMemo, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Pick several of something, or none meaning all of them.
 *
 * The grundschema's filters used to be Selects: everything, or one at a time.
 * A rektor comparing 4.1 with 4.2, reading the three teaching groups a class
 * is cut into, or looking at what two slöjd rooms hold between them, had to
 * choose between one of them and the whole school.
 *
 * AN EMPTY SELECTION IS "ALL", deliberately, rather than a sentinel value
 * beside the ids. "No filter" and "show everything" are the same state, and
 * giving them two representations is how one of them ends up handled in three
 * places out of four.
 *
 * SECTIONS ARE OPTIONAL and exist for the one list that needs them. A school
 * has a couple of dozen classes and can have hundreds of teaching groups, so
 * mixing those two into one list buries the
 * class a rektor wants. Teachers and rooms are one list each and pass a single
 * unlabelled section.
 *
 * IT IS A SMALL DIALOG AND NOT A MENU (A11y-1). It holds a search box, a button
 * that clears the choice and a list of boxes to tick, and a menu may hold none
 * of the first two: its items are all it owns, Tab is not a key in it, and the
 * box and the button were reached by no keyboard. Here they are what they are,
 * reached by Tab one after the other, and Escape closes the whole and gives the
 * focus back. It is not modal and not portaled: it lies after its trigger in the
 * page, so the tab order goes into it where the eye does. Once in, Tab goes
 * round inside it (Radix keeps it so in a dialog): Escape, or a click outside,
 * closes it.
 */
export interface FilterOption {
  id: string;
  name: string;
}

export interface FilterSection {
  /** Omitted for a single-section list, which needs no heading. */
  label?: string;
  options: FilterOption[];
}

export interface FilterPickerProps {
  sections: FilterSection[];
  /** Selected ids; empty means every option. */
  value: string[];
  onChange: (next: string[]) => void;
  /** What the trigger says, and what a screen reader calls the control. */
  label: string;
  /** What the trigger says when nothing is picked — "Alla lärare". */
  allLabel: string;
  /** Rendered with `{count}` when several are picked. */
  countLabel: (count: number) => string;
  className?: string;
}

export function FilterPicker({
  sections,
  value,
  onChange,
  label,
  allLabel,
  countLabel,
  className,
}: FilterPickerProps) {
  const tCommon = useTranslations("common");
  const [search, setSearch] = useState("");
  const headings = useId();
  // The panel is not Radix's popper (no portal), so it keeps itself in the window: pushed left when it would stick out past the right edge (the page would
  // scroll sideways while it is open). Scrolled into view below, on opening.
  const inWindow = useCallback((panel: HTMLDivElement | null) => {
    if (!panel) return;
    const over = panel.getBoundingClientRect().right - (document.documentElement.clientWidth - 8);
    if (over > 0) panel.style.marginLeft = `${-over}px`;
  }, []);

  const matching = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("sv");
    return sections
      .map((section) => ({
        ...section,
        options: needle
          ? section.options.filter((option) =>
              option.name.toLocaleLowerCase("sv").includes(needle),
            )
          : section.options,
      }))
      .filter((section) => section.options.length > 0);
  }, [sections, search]);

  const selected = new Set(value);
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((entry) => entry !== id) : [...value, id]);

  /*
   * The trigger says what is showing, not what the control is for. One is
   * NAMED — that is the case a rektor is in most of the time, and the name is
   * the whole answer; several are counted, because four names do not fit a
   * button and truncating them would name some and hide the rest.
   */
  const chosen =
    value.length === 1
      ? sections.flatMap((section) => section.options).find((option) => option.id === value[0])
      : undefined;
  const triggerLabel =
    value.length === 0 ? allLabel : (chosen?.name ?? countLabel(value.length));

  const empty = matching.length === 0;

  return (
    <DialogPrimitive.Root modal={false}>
      <span className="relative inline-flex">
        <DialogPrimitive.Trigger asChild>
          <Button
            variant="outline"
            className={cn("w-52 justify-between font-normal", className)}
            // What it shows is in what it is called, after what it is for: a speech user says the words on the button (WCAG 2.5.3), and a screen reader hears what is chosen.
            aria-label={`${label}: ${triggerLabel}`}
          >
            <span className="truncate">{triggerLabel}</span>
            <ChevronDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </DialogPrimitive.Trigger>
        <DialogPrimitive.Content
          ref={inWindow}
          aria-describedby={undefined}
          // Radix focuses without scrolling: a button near the window's foot left the focused search box, and the list, below it.
          onOpenAutoFocus={(event) => {
            const panel = event.currentTarget as HTMLElement;
            panel.scrollIntoView?.({ block: "nearest" });
            // On a touch screen the search box would bring up the screen keyboard over the list just opened: the panel takes the focus, and the box is a tap away.
            if (window.matchMedia?.("(pointer: coarse)").matches) {
              event.preventDefault();
              panel.focus();
            }
          }}
          className="absolute left-0 top-full z-[51] mt-1 max-h-96 w-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
          <div className="p-1">
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tCommon("search")}
              aria-label={tCommon("search")}
              className="h-8"
            />
          </div>
          <div className="-mx-1 my-1 h-px bg-muted" />
          <button
            type="button"
            aria-pressed={value.length === 0}
            onClick={() => onChange([])}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {value.length === 0 ? (
              <Check className="size-4" />
            ) : (
              <X className="size-4 opacity-50" />
            )}
            {allLabel}
          </button>
          {matching.map((section, index) => (
            <div key={section.label ?? index} role={section.label ? "group" : undefined} aria-labelledby={section.label ? `${headings}-${index}` : undefined}>
              {index > 0 ? <div className="-mx-1 my-1 h-px bg-muted" /> : null}
              {section.label ? (
                <p id={`${headings}-${index}`} className="px-2 py-1.5 text-sm font-semibold">
                  {section.label}
                </p>
              ) : null}
              {section.options.map((option) => (
                <label
                  key={option.id}
                  className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent focus-within:bg-accent"
                >
                  <input
                    type="checkbox"
                    checked={selected.has(option.id)}
                    onChange={() => toggle(option.id)}
                    className="size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  {option.name}
                </label>
              ))}
            </div>
          ))}
          {empty ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">{tCommon("noResults")}</p>
          ) : null}
        </DialogPrimitive.Content>
      </span>
    </DialogPrimitive.Root>
  );
}
