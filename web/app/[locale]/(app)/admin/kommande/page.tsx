"use client";

import { ComingPage } from "@/components/coming/coming-page";
import { WeeklyLimitCard } from "@/components/coming/weekly-limit-card";

/** /admin/kommande: the same list, with the school's weekly limit for the warning (components/coming/coming-page.tsx). */
export default function AdminComingPage() {
  return <ComingPage audience="admin" settings={(limit) => <WeeklyLimitCard limit={limit} />} />;
}
