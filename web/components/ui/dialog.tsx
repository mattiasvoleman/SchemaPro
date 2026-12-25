"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  /* Radix draws the overlay for a modal dialog only (modal={false} has none), so this mark says that what is behind cannot be reached: Ctrl+Z asks (use-schedule-history.ts). */
  <DialogPrimitive.Overlay
    ref={ref}
    data-modal-overlay=""
    className={cn(
      "fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    /** Greys out the built-in X (for dialogs that must not be dismissed yet). */
    closeDisabled?: boolean;
  }
>(({ className, children, closeDisabled, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  /*
   * What had focus when the dialog opened, to hand it back on close. Radix
   * returns focus only to a DialogTrigger, and nearly every dialog here is
   * opened from state instead (a row's Ta bort, a menu item, a header button),
   * so on close focus fell to <body> and a keyboard user who cancelled started
   * over from the top of the page. Only when focus is lost: a page that moved
   * focus on purpose, or prevented the default in its own onCloseAutoFocus,
   * keeps it where it put it, and an opener that is gone (the row just
   * deleted) is left alone.
   */
  const opener = React.useRef<HTMLElement | null>(null);
  /*
   * A dialog that turns non-modal (a drop's Gör plats, which leaves the board in reach) draws its content anew: Radix takes the one away and puts the other in, and each asks for
   * the focus. Neither is the dialog opening or closing, so the opener is kept: `content` is the node that is there now.
   */
  const content = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      content.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={contentRef}
        onOpenAutoFocus={(event) => {
          const active = document.activeElement;
          // Not the body: what was focused inside a content that has just been replaced is gone by now, and the opener from before stands.
          if (active instanceof HTMLElement && active !== document.body) opener.current = active;
          onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={(event) => {
          // The content being replaced: not the dialog closing, so no focus goes anywhere and the opener stands.
          if (content.current !== null && content.current !== event.target) {
            event.preventDefault();
            return;
          }
          onCloseAutoFocus?.(event);
          const target = opener.current;
          opener.current = null;
          if (event.defaultPrevented || !target?.isConnected) return;
          const active = document.activeElement;
          if (active && active !== document.body) return;
          event.preventDefault();
          target.focus();
        }}
        className={cn(
          /*
           * overflow-x-hidden IS NOT DECORATION. CSS resolves a single non-visible
           * overflow axis by forcing the other to `auto`, so `overflow-y-auto`
           * alone turns any content wider than the box into a sideways scrollbar
           * — which is what the edit-lesson dialog grew the day its footer got a
           * fifth button. A dialog that clips is a layout bug you can see and
           * fix; a dialog that scrolls sideways is one the reader has to operate.
           * The content below must therefore wrap or shrink; it may never widen.
           */
          /*
           * The height cap and the scroll are load-bearing, not polish.
           *
           * The box is centred with `top-1/2 -translate-y-1/2`, so a dialog taller
           * than the window does not overflow downwards where a page scroll might
           * still reach it — it grows equally past BOTH edges, and the top goes
           * somewhere nothing can scroll to. The title, and often the field the
           * dialog is about, end up off screen with no way back. Reported on the
           * timetable's "add lesson", whose list of teaching groups grows with the
           * school.
           *
           * `dvh` rather than `vh`: on a phone `vh` is the viewport WITHOUT the
           * browser's own chrome, so a `100vh` box is taller than what is actually
           * visible and puts the bottom of the dialog under the address bar.
           *
           * The scroll is on the whole box, so a long dialog's header scrolls away
           * with the rest. Pinning the header and footer and scrolling only the
           * middle reads better, but it means every one of the app's dialogs has
           * to be restructured to say which part is the middle; this fixes all
           * thirteen at once and does not lock that out later.
           */
          "fixed left-1/2 top-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto overflow-x-hidden border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 sm:rounded-lg",
          className,
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close
          disabled={closeDisabled}
          className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none disabled:opacity-40"
        >
          <X className="size-4" />
          {/* In the UI's language: it read "Close" in the Swedish app. */}
          <span className="sr-only">{useTranslations("common")("close")}</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col space-y-1.5 text-left", className)} {...props} />
);
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", className)}
    {...props}
  />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold leading-none tracking-tight", className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
