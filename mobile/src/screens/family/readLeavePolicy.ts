import { fetchLeavePolicy } from '../../services/leaveRequests';
import type { LeavePolicy } from '../../types';

/** The policy shapes the form and no more: a read that fails leaves the one in hand (the all-off one at first). */
export async function readLeavePolicy(): Promise<LeavePolicy | null> {
  try {
    return (await fetchLeavePolicy()) ?? null;
  } catch {
    return null;
  }
}
