import { ComingPage } from "@/components/coming/coming-page";

/** /teacher/kommande: the school's coming tests, hand-ins, homework and booked exams, and the teacher's own to add and change (components/coming/coming-page.tsx). */
export default function TeacherComingPage() {
  return <ComingPage audience="teacher" />;
}
