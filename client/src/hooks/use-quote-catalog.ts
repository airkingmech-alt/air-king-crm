import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/context/auth-context';
import { supabase } from '@/lib/supabase';
import { bakerEquipment, equipmentOrder } from '@/lib/supplier-equipment';
import type { PricebookItem } from '@/data/pricebook';
import { canAccess } from '@shared/access';

const empty: PricebookItem[] = [];
export function useQuoteCatalog(enabled: boolean) {
  const {profile} = useAuth();
  const company = profile?.company_id;
  const allowed = !!company && canAccess(profile, 'pricebook');
  const query = useQuery({
    queryKey: ['price-book', company, 'quote-grandaire', profile?.id],
    enabled: enabled && allowed,
    staleTime: 0,
    queryFn: async () => {
      if (!company || !allowed) throw new Error('Price Book access required.');
      const items: PricebookItem[] = [];
      const limit = 500;
      for (let offset=0; ; offset+=limit) {
        const {data,error} = await supabase.from('price_book_items')
          .select('id,item_type,category,brand,model,sku,name,active,unit,cost_cents,metadata')
          .eq('company_id', company).eq('item_type','equipment').eq('brand','Grandaire')
          .eq('category','Grandaire Equipment').eq('active',true).order('id').range(offset,offset+limit-1);
        if (error) throw error;
        for (const row of data || []) {
          const item = bakerEquipment(row);
          if (item) items.push(item);
        }
        if (!data || data.length < limit) break;
      }
      return items.sort(equipmentOrder);
    },
  });
  const error = !enabled ? '' : !allowed ? 'Price Book access is required for Baker equipment.'
    : query.isError ? 'Could not load Baker prices. Try again.'
    : query.isSuccess && !query.data.length ? 'No priced Grandaire equipment found. Check the Price Book.' : '';
  return { items: !enabled || error || query.isFetching ? empty : query.data ?? empty,
    loading: !!(enabled && allowed && query.isFetching), error, retry: () => { void query.refetch(); } };
}
