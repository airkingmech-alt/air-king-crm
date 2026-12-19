import {useQuery} from "@tanstack/react-query";
import {useAuth} from "@/context/auth-context";
import {supabase} from "./supabase";

export function useReviewAccess(){
  const {session,profile}=useAuth();
  const account=session?.user.id??"";
  const eligible=!!account&&profile?.id===account&&profile.role==="owner";
  const access=useQuery({
    queryKey:["private-review-access",account,profile?.company_id],
    enabled:eligible, retry:false, gcTime:0, staleTime:10000, refetchInterval:30000,
    refetchOnWindowFocus:"always",
    queryFn:async()=>{
      const {data,error}=await supabase.from("ak_review_access").select("user_id,company_id").eq("user_id",account).maybeSingle();
      if(error)throw error;
      return data?.user_id===account&&data?.company_id===profile?.company_id;
    }
  });
  return {account,allowed:eligible&&access.isSuccess&&access.data===true,pending:eligible&&access.isPending};
}
