import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useToast } from "@/hooks/use-toast";
import { setLeadArchived, type ArchiveableLead } from "../../../shared/lead-archive";

export function useLeadArchive() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({lead, archived}: {lead: ArchiveableLead; archived: boolean}) => setLeadArchived(supabase, lead, archived),
    onSuccess: async (_row, {lead, archived}) => {
      await Promise.all([
        qc.invalidateQueries({queryKey:["leads",lead.company_id]}),
        qc.invalidateQueries({queryKey:["dashboard-leads"]}),
        qc.invalidateQueries({queryKey:["luci-alerts"]}),
      ]);
      toast({title: archived ? "Lead archived" : "Lead restored", description: archived ? "Find it under Archived in Leads Inbox." : "It is back in the active lead list."});
    },
    onError: (error: Error) => toast({title: "Could not update lead archive",description:error.message,variant:"destructive"}),
  });
}
