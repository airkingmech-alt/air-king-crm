import type { SupabaseClient } from "@supabase/supabase-js";
import { updateVersioned } from "./versioned-save";

export const leadStatuses = ["new", "contacted", "qualified", "appointment", "quoted", "won", "lost", "spam"] as const;
export type LeadStatus = typeof leadStatuses[number];
export type LeadFilter = "all" | "open" | "archived" | LeadStatus;
export const closedLeadStatuses: readonly LeadStatus[] = ["won", "lost", "spam"];
export type ArchiveableLead = { id: string; company_id: string; updated_at: string; archived_at: string | null };

export function matchesLeadFilter(lead: { status: LeadStatus; archived_at: string | null }, filter: LeadFilter): boolean {
  if (filter === "archived") return lead.archived_at != null;
  if (lead.archived_at != null) return false;
  return filter === "all" || (filter === "open" ? !closedLeadStatuses.includes(lead.status) : lead.status === filter);
}

export async function setLeadArchived(client: SupabaseClient, lead: ArchiveableLead, archived: boolean) {
  // Only modify the archive field. Preserve status, conversion, source and all form answers.
  return await updateVersioned(client, "leads", lead, { archived_at: archived ? new Date().toISOString() : null });
}
