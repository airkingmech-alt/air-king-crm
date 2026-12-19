// Read-only counts. These are CRM statuses, never a proxy for sales dollars.
type WebLead = {
  id:string; source:string; status:string; created_at:string; phone?:string|null;
  metadata?:{attribution?:{utm_source?:unknown;utm_campaign?:unknown}}|null;
};
export function campaignReport(rows: WebLead[], now=Date.now()) {
  const start = now - 28 * 86400000;
  const data = rows.filter(l => l.source==="website" && l.status!=="spam" &&
    Date.parse(l.created_at)>=start && Date.parse(l.created_at)<=now)
    .sort((a,b) => Date.parse(a.created_at)-Date.parse(b.created_at) || a.id.localeCompare(b.id));
  const groups = new Map<string,{label:string;won:boolean;qualified:boolean}>();
  for(const l of data) {
    const phone = String(l.phone??"").replace(/\D/g,"").slice(-10);
    const key = phone.length===10 ? "tel-"+phone : "lead-"+l.id;
    const tags=l.metadata?.attribution;
    const source=String(tags?.utm_source??"").toLowerCase();
    const name=String(tags?.utm_campaign??"").toLowerCase();
    const channel=source==="google"?"Google":source==="facebook"?"Facebook":source?"Other tagged":"Untagged";
    const topic=/^(gbp_(profile|booking)|winter27_(no_heat|ducts|compare|tune_up|heat_pump|care|commercial|mini_split)|ak_[a-z0-9_-]{1,55})$/.test(name)
      ? name.replace(/^(winter27_|ak_)/,"").replaceAll("_"," ") : "";
    const group=groups.get(key)??{label:channel+(topic&&source?" · "+topic:""),won:false,qualified:false};
    group.won ||= l.status==="won";
    group.qualified ||= l.status==="qualified";
    groups.set(key,group);
  }
  const stats=new Map<string,{label:string;groups:number;qualified:number;won:number}>();
  for(const g of Array.from(groups.values())){
    const s=stats.get(g.label)??{label:g.label,groups:0,qualified:0,won:0};
    s.groups++;
    if(g.won) s.won++;
    else if(g.qualified) s.qualified++;
    stats.set(g.label,s);
  }
  return {forms:data.length,contacts:groups.size,
    rows:Array.from(stats.values()).sort((a,b)=>b.groups-a.groups||a.label.localeCompare(b.label))};
}
