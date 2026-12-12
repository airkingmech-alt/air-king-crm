import {ServiceBook} from "@/components/service-book";
import {billLines,type ServiceLine} from "@shared/service-pricing";
import {Wrench,HardHat} from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { customerInvoiceAddresses, INVOICE_ADDRESS_MAX, INVOICE_ADDRESS_MAX_LINES, normalizeInvoiceAddress } from "@shared/invoice-address";
import { documentNumber } from "../../../shared/document-number";
import { isUnpaidInvoice } from "../../../shared/dashboard";
import { useQuery } from "@tanstack/react-query";
import { canAccess } from "../../../shared/access";
import { prepareInvoiceLines, saveInvoiceThenSend } from "../../../shared/invoice-workflow";
import { guardSave } from "@/lib/confirmed-save";
import { InvoicePdfButton } from "@/components/invoice-pdf-button";
import { DocumentActions } from "@/components/document-actions";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  Search,
  DollarSign,
  Send,
  Plus,
  Copy,
  Mail,
  MessageSquare,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useData } from "@/context/data-context";
import { fmtCurrencyExact as fmtCurrency, type InvoiceStatus } from "@/data/mock-data";
import { CustomerCombobox } from "@/components/customer-combobox";
import { pricebook } from "@/data/pricebook";
import { crm } from "@/lib/crm-api";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/context/auth-context";
import { fetchCatalogItems } from "@/lib/catalog-query";
import { assertCatalogPrice, isCatalogVisible, matchesCatalogSearch, needsCatalogPrice, type CatalogMetadata } from "../../../shared/pricebook-catalog";

type CatalogItem = {
  id: string;
  item_type: "equipment" | "part" | "service" | "labor";
  name: string;
  description: string;
  price_cents: number;
  active: boolean;
  brand: string | null;
  model: string | null;
  category: string;
  sku: string | null;
  unit: string;
  metadata?: CatalogMetadata;
};

const statusConfig: Record<InvoiceStatus, { color: string; badge: string }> = {
  Void: {
    color: "text-muted-foreground",
    badge: "bg-muted text-muted-foreground",
  },
  Draft: {
    color: "text-muted-foreground",
    badge: "bg-muted text-muted-foreground",
  },
  Sent: {
    color: "text-sky-600",
    badge: "bg-sky-100 text-sky-700 dark:bg-sky-950/30 dark:text-sky-400",
  },
  Paid: {
    color: "text-emerald-600",
    badge:
      "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400",
  },
  Overdue: {
    color: "text-rose-600",
    badge: "bg-rose-100 text-rose-700 dark:bg-rose-950/30 dark:text-rose-400",
  },
  Partial: {
    color: "text-amber-600",
    badge:
      "bg-amber-100 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400",
  },
};

export default function Invoices() {
  const { toast } = useToast();
  const { profile } = useAuth();
  const reportsAllowed = canAccess(profile, "reports") && canAccess(profile, "invoices");
  const receipts = useQuery({
    queryKey: ["receipt-summary", profile?.id],
    queryFn: () => crm("crm/reports/receipts"),
    enabled: reportsAllowed,
    refetchInterval: 30000,
  });
  const { invoices, createInvoice, customers, workOrders, quotes, memberships } = useData();
  const [, navigate] = useLocation();
  const initialJobId = new URLSearchParams(window.location.hash.split("?")[1] || "").get("job");
  const initializedJob = useRef(false);
  const [workOrderId,setWorkOrderId] = useState("");
  const [projectName,setProjectName] = useState("");
  const [constructionStage,setConstructionStage] = useState<""|"Rough-in"|"Finish">("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"All" | "Unpaid" | InvoiceStatus>(()=>new URLSearchParams(window.location.hash.split("?")[1] || "").get("filter")==="Unpaid"?"Unpaid":"All");
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [sendInvoice, setSendInvoice] = useState<(typeof invoices)[0] | null>(
    null,
  );
  const [sendTarget, setSendTarget] = useState({ email: "", phone: "" });
  const [invoiceEquipment, setInvoiceEquipment] = useState<string[]>([]);
  const [step,stepTo]=useState<"choose"|"service"|"install"|"edit">("choose");
  const [started,startServices]=useState(false);
  const [quoteQuery,searchQuotes]=useState("");
  const [planId,selectPlan]=useState("");
  const [lineItems, setLineItems] = useState<ServiceLine[]>([{ description: "", quantity: "1", unitPrice: "" }]);
  const [includeCardFee, setIncludeCardFee] = useState(true);
  const [cardFeePercent, setCardFeePercent] = useState("3");
  const [saving, setSaving] = useState(false);
  const [savedResult,setSavedResult]=useState<{id:string;deliveryError:string|null}|null>(null);
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogEquipment, setCatalogEquipment] = useState<CatalogItem[]>([]);
  const [form, setForm] = useState({
    customer: "",
    description: "",
    amount: "",
    dueDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
  });

  const today=new Date().toLocaleDateString("sv-SE",{timeZone:"America/Chicago"});
  const plans=memberships.filter(m=>m.customerId===form.customer&&m.status==="Active"&&m.startDate<=today&&m.renewalDate>=today&&m.tierPlan);
  const plan=plans.length===1?plans[0]:plans.find(m=>m.id===planId);
  const percent=plan?.tierPlan?.repairDiscountPercent??0;
  const billed=billLines(lineItems,percent);
  const needsPlan=lineItems.some(l=>l.repair)&&plans.length>1&&!plan&&planId!=="none";
  const addService=(line:ServiceLine)=>{
    setLineItems(prev=>[...prev.filter(l=>l.description.trim()||l.unitPrice.trim()),line]);
    stepTo("edit");
  };
  let invoicePreview: ReturnType<typeof prepareInvoiceLines> | null = null;
  try { invoicePreview = prepareInvoiceLines(billed); } catch { /* Show totals only for valid lines. */ }
  const [addressOverride, setAddressOverride] = useState<string | undefined>();
  const invoiceAddresses = customerInvoiceAddresses(customers.find(customer => customer.id === form.customer));
  const invoiceAddress = addressOverride ?? invoiceAddresses.defaultAddress;

  useEffect(()=>{
    const job=workOrders.find(w=>w.id===initialJobId);
    if(!job || initializedJob.current)return;
    initializedJob.current=true;
    stepTo("edit");setWorkOrderId(job.id);setProjectName(job.projectName || job.property);
    setConstructionStage(job.type === "New Construction - Rough-in" ? "Rough-in" : job.type === "New Construction - Finish" ? "Finish" : "");
    setForm(f=>({...f,customer:job.customerId}));
    setLineItems([{description:`${job.type} — ${job.description || job.projectName || job.property}`,quantity:"1",unitPrice:""}]);
    setShowCreateDialog(true);
  },[initialJobId,workOrders]);
  const filtered = invoices.filter((inv) => {
    const matchesSearch =
      inv.customerName.toLowerCase().includes(search.toLowerCase()) ||
      inv.id.toLowerCase().includes(search.toLowerCase()) ||
      documentNumber(inv).toLowerCase().includes(search.toLowerCase()) ||
      (inv.projectName || "").toLowerCase().includes(search.toLowerCase()) ||
      (inv.constructionStage || "").toLowerCase().includes(search.toLowerCase());
    const matchesFilter = filter === "All" || (filter === "Unpaid" ? isUnpaidInvoice(inv) : inv.status === filter);
    return matchesSearch && matchesFilter;
  });

  const totalOutstanding = invoices
    .filter((inv) => ["Sent", "Partial", "Overdue"].includes(inv.status))
    .reduce((sum, inv) => sum + (inv.amount - inv.paidAmount), 0);
  const overdueCount = invoices.filter(
    (inv) => inv.status === "Overdue",
  ).length;

  useEffect(() => {
    if (!showCreateDialog || !profile) return;
    let cancelled = false;
    fetchCatalogItems(profile.company_id).then(data => {
      if (!cancelled) setCatalogItems((data as CatalogItem[]).filter(isCatalogVisible).sort((a,b) => a.name.localeCompare(b.name, "en-US", { numeric: true })));
    }).catch(error => {
      if (!cancelled) toast({ title: "Could not load the Price Book", description: error.message, variant: "destructive" });
    });
    return () => { cancelled = true; };
  }, [profile, showCreateDialog, toast]);

  const addCatalogItem = (item: CatalogItem) => {
    try { assertCatalogPrice(item); } catch (error) {
      toast({ title: "Price needed", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
      return;
    }
    if (item.item_type === "equipment") {
      setCatalogEquipment((current) => current.some((candidate) => candidate.id === item.id) ? current : [...current, item]);
    }
    setLineItems((current) => {
      const blankIndex = current.findIndex((line) => !line.description.trim() && !line.unitPrice);
      const line = {
        description: item.metadata?.supplier ? `${item.name} (per ${item.unit})` : item.description.trim() || item.name,
        quantity: "1",
        unitPrice: (item.price_cents / 100).toFixed(2),
      };
      return blankIndex >= 0
        ? current.map((candidate, index) => (index === blankIndex ? line : candidate))
        : [...current, line];
    });
  };

  const handleSubmit = guardSave("invoice-form", async (e: React.FormEvent, sendNow = false) => {
    e.preventDefault();
    if (!form.customer) {
      toast({ title: "Select a customer", description: "Please choose a customer for this invoice.", variant: "destructive" });
      return;
    }
    if(constructionStage && !projectName.trim())throw new Error("Enter the house address or project / lot name.");
    if(needsPlan)throw new Error("Select the covered Crown Care system or no coverage.");
    const {items:cleanItems,amount}=prepareInvoiceLines(billed);
    const billingAddress = normalizeInvoiceAddress(invoiceAddress);
    if (Array.from(billingAddress).length > INVOICE_ADDRESS_MAX || billingAddress.split("\n").length > INVOICE_ADDRESS_MAX_LINES)
      throw new Error("Enter an address up to four lines and 300 characters.");
    if(includeCardFee && (!cardFeePercent.trim() || !Number.isFinite(Number(cardFeePercent)) || Number(cardFeePercent)<0 || Number(cardFeePercent)>3)) throw new Error("Enter a fee between 0% and 3%.");
    setSaving(true);
    try {
      const custName = customers.find((customer) => customer.id === form.customer)?.name || "Customer";
      const outcome = await saveInvoiceThenSend(() => createInvoice({
        customerId: form.customer,
        customerName: custName,
        billingAddress,
        amount,
        cardFeePercent: includeCardFee ? Number(cardFeePercent) : 0,
        description: cleanItems[0].description,
        items: cleanItems,
        dueDate: form.dueDate,
        workOrderId: workOrderId || undefined,
        projectName, constructionStage: constructionStage || undefined,
        equipmentItems: invoiceEquipment,
        installedEquipment: catalogEquipment.map((item) => ({
          brand: item.brand,
          model: item.model,
          category: item.category,
          description: item.description || item.name,
        })),
      }), invoice => {
        setSavedResult({id:invoice.id,deliveryError:null});
        setShowCreateDialog(false);selectPlan("");stepTo("choose");
        setForm({customer:"",description:"",amount:"",dueDate:new Date(Date.now()+30*86400000).toISOString().slice(0,10)});
        setLineItems([{description:"",quantity:"1",unitPrice:""}]);
        setInvoiceEquipment([]);setCatalogEquipment([]);setAddressOverride(undefined);
        setIncludeCardFee(true);setCardFeePercent("3");
        setWorkOrderId("");setProjectName("");setConstructionStage("");
      }, sendNow ? async invoice => {
        const response=await crm(`crm/invoice/${invoice.id}/send`,"POST",{channels:["email"]},crypto.randomUUID());
        const failed=response.messages?.filter((message:any)=>message.status==="failed") || [];
        if(failed.length)throw new Error(failed.map((message:any)=>message.error || "Email could not be queued.").join(" "));
      } : undefined);
      setSavedResult({id:outcome.invoice.id,deliveryError:outcome.deliveryError});
      window.dispatchEvent(new Event("crm-refresh"));
      toast({
        title:outcome.deliveryError ? "Invoice saved; email needs attention" : sendNow ? "Invoice saved and queued for email" : "Invoice saved as draft",
        description:outcome.deliveryError || `${custName} — ${fmtCurrency(amount)}`,
        ...(outcome.deliveryError ? {variant:"destructive" as const} : {}),
      });
    } catch (error: any) {
      toast({ title: "Could not save invoice", description: error.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  });

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-4">
      {savedResult&&<div role="status" className="rounded-lg border p-4 flex flex-wrap items-center justify-between gap-3">
        <div><p className="font-medium">Invoice {documentNumber(invoices.find(i => i.id === savedResult.id)) || savedResult.id} saved</p>
        <p className="text-sm text-muted-foreground">{savedResult.deliveryError ? `${savedResult.deliveryError} Open this invoice to review delivery before retrying.` : "Open the saved invoice to review its details or delivery history."}</p></div>
        <Link href={`/invoices/view/${savedResult.id}`}><Button variant="outline">Open invoice</Button></Link>
      </div>}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Invoices</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {invoices.length} invoices · {overdueCount} overdue
          </p>
        </div>
        <Button
          size="sm"
          className="bg-primary text-primary-foreground"
          onClick={() => {startServices(false);searchQuotes("");stepTo("choose");setShowCreateDialog(true)}}
          data-testid="button-create-invoice"
        >
          <Plus size={16} className="mr-1.5" /> Create Invoice
        </Button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-3 gap-3">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Outstanding</p>
            <p className="text-xl font-bold text-rose-600 mt-1">
              {fmtCurrency(totalOutstanding)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Collected (MTD)</p>
            <p className="text-xl font-bold text-emerald-600 mt-1">
              {!reportsAllowed ? "Restricted" : receipts.isError ? "Unavailable" : receipts.isPending ? "…" : fmtCurrency(receipts.data.monthToDateCents / 100)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Overdue</p>
            <p className="text-xl font-bold text-amber-600 mt-1">
              {overdueCount}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            placeholder="Search by invoice # or customer..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {(
            ["All", "Unpaid", "Draft", "Sent", "Partial", "Paid", "Overdue", "Void"] as const
          ).map((f) => (
            <Button
              key={f}
              variant={filter === f ? "default" : "outline"}
              size="sm"
              onClick={() => setFilter(f)}
              className="text-xs"
            >
              {f}
            </Button>
          ))}
        </div>
      </div>

      {/* Invoice List */}
      <div className="space-y-3">
        {filtered.map((inv) => {
          const outstanding = inv.amount - inv.paidAmount;
          return (
            <Card key={inv.id} className="hover:shadow-md transition-shadow cursor-pointer focus-within:ring-2 focus-within:ring-primary"
              onClick={(e) => { if (!(e.target as HTMLElement).closest("a,button,input,select,textarea")) navigate(`/invoices/view/${inv.id}`); }}>
              <CardContent className="p-4">
                <div className="flex items-start gap-3 flex-wrap">
                  <div className="flex flex-col items-center justify-center w-14 h-14 rounded-lg bg-muted shrink-0">
                    <DollarSign
                      size={18}
                      className={statusConfig[inv.status].color}
                    />
                    <Link href={`/invoices/view/${inv.id}`} className="text-[9px] font-semibold mt-0.5 text-primary underline" aria-label={`Open invoice ${documentNumber(inv)}`}>
                      {documentNumber(inv)}
                    </Link>
                  </div>
                  <div className="flex-1 min-w-0">
                    <Link href={`/customers/${inv.customerId}`}>
                      <p className="text-sm font-medium hover:text-primary cursor-pointer">
                        {inv.customerName}
                      </p>
                    </Link>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium ${statusConfig[inv.status].badge}`}
                      >
                        {inv.status}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Due {inv.dueDate}
                      </span>
                      {inv.sentDate && (
                        <span className="text-xs text-muted-foreground">
                          · Sent {inv.sentDate}
                        </span>
                      )}
                    </div>
                    {inv.constructionStage && <p className="mt-1 text-sm font-medium">{inv.constructionStage} · {inv.projectName}</p>}
                    {/* Line items preview */}
                    {inv.items.length > 0 && (
                      <div className="mt-2 space-y-0.5">
                        {inv.items.slice(0, 2).map((item, i) => (
                          <div key={i} className="flex justify-between text-xs">
                            <span className="text-muted-foreground truncate">
                              {item.description}
                            </span>
                            <span className="text-muted-foreground">
                              {fmtCurrency(item.amount)}
                            </span>
                          </div>
                        ))}
                        {inv.items.length > 2 && (
                          <p className="text-[10px] text-muted-foreground">
                            +{inv.items.length - 2} more items
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <p className="text-lg font-bold">
                      {fmtCurrency(inv.amount)}
                    </p>
                    {inv.paidAmount > 0 && inv.paidAmount < inv.amount && (
                      <p className="text-xs text-emerald-600">
                        Paid: {fmtCurrency(inv.paidAmount)}
                      </p>
                    )}
                    {outstanding > 0 &&
                      inv.status !== "Paid" &&
                      inv.status !== "Draft" && (
                        <p className="text-xs text-rose-600">
                          Balance: {fmtCurrency(outstanding)}
                        </p>
                      )}
                    <div className="flex gap-1 mt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-[10px] h-7 px-2"
                        onClick={() => {
                          setSendInvoice(inv);
                          setSendTarget({ email: "", phone: "" });
                        }}
                        data-testid={`button-send-invoice-${inv.id}`}
                      >
                        <Send size={11} className="mr-1" /> Send
                      </Button>
                      <InvoicePdfButton invoice={inv} compact />
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {filtered.length === 0 && (
        <div className="text-center py-12">
          <p className="text-sm text-muted-foreground">No invoices found.</p>
        </div>
      )}

      {/* Create Invoice Dialog */}
      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="sm:max-w-[720px] max-h-[90dvh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Create New Invoice</DialogTitle>
            <DialogDescription>
              {step==="choose"?"What type of work did you complete?":step==="service"?"Select a repair or describe the work.":step==="install"?"Start fresh or open an approved quote to invoice it.":"Review the customer and charges before saving."}
            </DialogDescription>
          </DialogHeader>
          {started&&<div hidden={step!=="service"} className="space-y-3">
            <div className="flex justify-between"><Button variant="ghost" onClick={()=>stepTo("choose")}>← Back</Button><Button variant="outline" onClick={()=>stepTo("edit")}>Review invoice</Button></div>
            <ServiceBook add={addService}/>
          </div>}
          {step==="choose"?<>
            {(form.customer||lineItems.some(l=>l.description||l.unitPrice))&&<div className="rounded-lg border p-3 text-sm">Continuing unsaved invoice · {customers.find(c=>c.id===form.customer)?.name||"No customer selected"}<Button variant="outline" className="mt-2 w-full" onClick={()=>{
              if(!window.confirm("Discard this unsaved invoice and start fresh?"))return;
              setForm({customer:"",description:"",amount:"",dueDate:new Date(Date.now()+30*86400000).toISOString().slice(0,10)});
              setLineItems([{description:"",quantity:"1",unitPrice:""}]);setInvoiceEquipment([]);setCatalogEquipment([]);setAddressOverride(undefined);
              setIncludeCardFee(true);setCardFeePercent("3");setWorkOrderId("");setProjectName("");setConstructionStage("");selectPlan("");startServices(false);
            }}>Discard and start fresh</Button></div>}
            <div className="grid grid-cols-2 gap-3">
            <Button className="h-32 flex-col gap-3 text-xl" onClick={()=>{startServices(true);stepTo("service")}}><Wrench size={32}/>Service</Button>
            <Button variant="outline" className="h-32 flex-col gap-3 text-xl" onClick={()=>stepTo("install")}><HardHat size={32}/>Install</Button>
            </div>
            {(form.customer||lineItems.some(l=>l.description||l.unitPrice))&&<Button variant="secondary" onClick={()=>stepTo("edit")}>Resume unsaved invoice</Button>}
          </>:step==="service"?null:step==="install"?<>
            <Button variant="ghost" onClick={()=>stepTo("choose")}>← Back</Button>
            <Button className="h-14" onClick={()=>stepTo("edit")}>Manual install invoice</Button>
            <Label>Approved quotes</Label>
            <Input placeholder="Search customer, quote or project" value={quoteQuery} onChange={e=>searchQuotes(e.target.value)}/>
            {quotes.filter(q=>q.status==="Won"&&[q.customerName,q.title,documentNumber(q)].join(" ").toLowerCase().includes(quoteQuery.trim().toLowerCase())).map(q=>{
              const existing=invoices.find(i=>i.quoteId===q.id||workOrders.some(w=>w.quoteId===q.id&&w.id===i.workOrderId));
              return <button key={q.id} className="rounded-lg border p-3 text-left hover:bg-muted" onClick={()=>navigate(existing?"/invoices/view/"+existing.id:"/proposals/"+q.id)}><strong>{q.customerName} · {documentNumber(q)}</strong><p>{q.title}</p><span className="text-sm text-primary">{existing?"Open invoice":"Review approved quote → Create Invoice"}</span></button>
            })}
            {!quotes.some(q=>q.status==="Won")&&<p>No approved quotes available.</p>}
          </>:<form onSubmit={handleSubmit} className="min-w-0 space-y-4">
            <div className="flex justify-between"><Button variant="ghost" type="button" onClick={()=>stepTo("choose")}>← Options</Button>
            <Button type="button" onClick={()=>{startServices(true);stepTo("service")}}>+ Add service</Button></div>
            <div className="space-y-2">
              <Label>Customer *</Label>
              <CustomerCombobox
                value={form.customer}
                onChange={(v) => {selectPlan("");setForm({ ...form, customer: v });setAddressOverride(undefined);setWorkOrderId("");}}
                testId="select-invoice-customer"
              />
            </div>
            {form.customer&&lineItems.some(l=>l.repair)&&<div className="rounded-lg bg-muted p-3 text-sm">
              {plans.length>1&&<select aria-label="Covered system" className="w-full bg-background p-2" value={planId} onChange={e=>selectPlan(e.target.value)}><option value="">Choose covered system</option>{plans.map(m=><option key={m.id} value={m.id}>{m.propertyAddress} · {m.systemDescription} · {m.tierPlan?.name}</option>)}<option value="none">No coverage</option></select>}
              {plan?<p>Crown Care {plan.tierPlan?.name} · {percent}% off eligible repairs · {plan.propertyAddress} {plan.systemDescription}</p>:!needsPlan&&<p>No verified Crown Care discount applied. Check coverage before sending.</p>}
            </div>}
            {form.customer && <div className="space-y-2">
              <Label htmlFor="new-invoice-address">Billing address on invoice</Label>
              <Textarea id="new-invoice-address" value={invoiceAddress} rows={2} maxLength={INVOICE_ADDRESS_MAX} onChange={event => setAddressOverride(event.target.value)} />
              {invoiceAddresses.options.length > 1 && <select aria-label="Use a saved customer address" className="flex h-10 w-full rounded-md border bg-background px-3 text-sm" value="" onChange={event => setAddressOverride(invoiceAddresses.options[Number(event.target.value)])}>
                <option value="" disabled>Use a saved customer address</option>
                {invoiceAddresses.options.map((address, index) => <option key={address} value={index}>{address.replaceAll("\n", ", ")}</option>)}
              </select>}
              <Button type="button" variant="ghost" size="sm" disabled={!invoiceAddress} onClick={() => setAddressOverride("")}>Remove address</Button>
            </div>}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2"><Label htmlFor="invoice-stage">Construction stage</Label><select id="invoice-stage" className="flex h-10 w-full rounded-md border bg-background px-3 text-sm" value={constructionStage} onChange={e=>{setConstructionStage(e.target.value as ""|"Rough-in"|"Finish");setWorkOrderId("");}}><option value="">Standard invoice</option><option>Rough-in</option><option>Finish</option></select></div>
              <div className="space-y-2"><Label htmlFor="invoice-project">House / project / lot{constructionStage ? " *" : ""}</Label><Input id="invoice-project" required={!!constructionStage} maxLength={200} value={projectName} onChange={e=>setProjectName(e.target.value)} placeholder="123 Main St · Lot 12"/></div>
            </div>
            {constructionStage && <div className="space-y-2"><Label htmlFor="invoice-job">Link scheduled stage (optional)</Label><select id="invoice-job" className="flex h-10 w-full rounded-md border bg-background px-3 text-sm" value={workOrderId} onChange={e=>{setWorkOrderId(e.target.value);const job=workOrders.find(w=>w.id===e.target.value);if(job)setProjectName(job.projectName || job.property);}}><option value="">No linked job</option>{workOrders.filter(w=>w.customerId===form.customer && w.type===`New Construction - ${constructionStage}`).map(w=><option key={w.id} value={w.id}>{w.projectName || w.property} · {w.scheduledDate} · {w.id}</option>)}</select><p className="text-xs text-muted-foreground">Enter only this stage’s agreed amount. The customer pays this invoice in full.</p></div>}
            <div className="space-y-2">
              <div className="flex items-center justify-between"><Label>Invoice items *</Label><Button type="button" size="sm" variant="outline" onClick={() => setLineItems([...lineItems,{description:"",quantity:"1",unitPrice:""}])}><Plus size={14} className="mr-1"/>Add line</Button></div>
              <div className="space-y-2">
                {lineItems.map((item,index)=><div key={index} className="grid grid-cols-[1fr_1fr_36px] sm:grid-cols-[1fr_76px_110px_36px] gap-2 items-end">
                  <div className="col-span-3 sm:col-span-1"><Label className="text-xs">Description / labor details</Label><Input value={item.description} onChange={e=>setLineItems(lineItems.map((x,i)=>i===index?{...x,description:e.target.value}:x))} placeholder={index===0?"Diagnostic labor, capacitor, installation…":""}/></div>
                  <div><Label className="text-xs">{item.perPound?"Pounds":"Qty"}</Label><Input type="number" min=".001" step=".001" value={item.quantity} onChange={e=>setLineItems(lineItems.map((x,i)=>i===index?{...x,quantity:e.target.value}:x))}/></div>
                  <div><Label className="text-xs">{item.perPound?"Price / lb":"Unit price"}</Label><Input type="number" min="0" step=".01" value={item.unitPrice} onChange={e=>setLineItems(lineItems.map((x,i)=>i===index?{...x,unitPrice:e.target.value}:x))}/></div>
                  <Button type="button" size="icon" variant="ghost" aria-label="Remove line" onClick={()=>setLineItems(lineItems.length===1?[{description:"",quantity:"1",unitPrice:""}]:lineItems.filter((_,i)=>i!==index))}>×</Button>
                  {item.repair!==undefined&&<label className="col-span-full text-xs flex items-center gap-2"><input type="checkbox" checked={item.repair} onChange={e=>setLineItems(lineItems.map((x,i)=>i===index?{...x,repair:e.target.checked}:x))}/>Crown Care eligible {item.repair&&percent>0&&item.unitPrice?" · "+fmtCurrency(Number(billed[index].unitPrice))+" each after discount":""}</label>}
                </div>)}
              </div>
              <details><summary className="cursor-pointer py-2">Add equipment, parts or labor</summary>
            <div className="space-y-2">
              <Label>Add from Price Book</Label>
              <Input
                placeholder="Search equipment, parts, services, or labor…"
                value={catalogSearch}
                onChange={(event) => setCatalogSearch(event.target.value)}
              />
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border p-2">
                {catalogItems
                  .filter((item) => !item.metadata?.serviceGuide && matchesCatalogSearch(item, catalogSearch))
                  .map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() => addCatalogItem(item)}
                      disabled={needsCatalogPrice(item)}
                      className="flex w-full items-center justify-between gap-3 rounded-md p-2 text-left text-xs hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <span><span className="font-semibold">{item.name}</span><span className="ml-2 capitalize text-muted-foreground">{item.item_type}</span></span>
                      <span className="font-semibold shrink-0">{needsCatalogPrice(item) ? "Price needed" : `${fmtCurrency(item.price_cents / 100)} / ${item.unit}`}</span>
                    </button>
                  ))}
                {!catalogItems.length && <p className="p-2 text-xs text-muted-foreground">No active Price Book items yet. You can still enter invoice lines manually.</p>}
                {!!catalogItems.length && !catalogItems.some(item => matchesCatalogSearch(item, catalogSearch)) && <p className="p-2 text-xs text-muted-foreground">No matching products. Try a size, supplier, SKU, or model.</p>}
              </div>
            </div>
              </details>
              <div className="rounded-lg border p-3 space-y-2">
                <Label htmlFor="include-card-fee" className="flex items-center gap-2 cursor-pointer">
                  <input id="include-card-fee" type="checkbox" checked={includeCardFee} onChange={e=>setIncludeCardFee(e.target.checked)} />
                  Apply credit-card fee at online checkout
                </Label>
                {includeCardFee && <div className="flex items-end justify-between gap-3">
                  <div><Label htmlFor="card-fee-percent">Fee (%)</Label><Input id="card-fee-percent" className="w-28" type="number" min="0" max="3" step="0.01" required value={cardFeePercent} onChange={e=>setCardFeePercent(e.target.value)} /></div>
                  <span className="font-medium">{invoicePreview ? fmtCurrency(Math.round(invoicePreview.amount * Number(cardFeePercent)) / 100) : "—"}</span>
                </div>}
                <p className="text-xs text-muted-foreground">Added only at Stripe checkout for an eligible credit card. Cash, check, debit and prepaid have no added fee. The invoice amount stays unchanged. Set the rate no higher than your processing cost or 3%, whichever is lower.</p>
              </div>
              <div className="text-right font-semibold">Invoice total before any card fee: {invoicePreview ? fmtCurrency(invoicePreview.amount) : "—"}</div>
            </div>
            <div className="space-y-2"><Label htmlFor="inv-due">Due Date</Label><Input id="inv-due" type="date" value={form.dueDate} onChange={(e)=>setForm({...form,dueDate:e.target.value})}/></div>
            <div className="space-y-2">
              <Label>Equipment installed</Label>
              <p className="text-xs text-muted-foreground">
                Optional — selected equipment is added to the customer's
                Equipment tab.
              </p>
              <div className="max-h-48 overflow-y-auto rounded-lg border p-2 space-y-1">
                {pricebook
                  .filter((item) =>
                    [
                      "Condenser",
                      "Evaporator Coil",
                      "Air Handler",
                      "Furnace",
                      "Heat Pump",
                    ].includes(item.category),
                  )
                  .map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() =>
                        setInvoiceEquipment((current) =>
                          current.includes(item.id)
                            ? current.filter((id) => id !== item.id)
                            : [...current, item.id],
                        )
                      }
                      className={`w-full rounded-md border p-2 text-left text-xs ${invoiceEquipment.includes(item.id) ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted"}`}
                    >
                      <span className="font-semibold">{item.model}</span> —{" "}
                      {item.description}
                    </button>
                  ))}
              </div>
            </div>
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowCreateDialog(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="outline" disabled={saving} data-testid="button-submit-invoice">
                {saving ? "Saving…" : "Save Draft"}
              </Button>
              <Button type="button" disabled={saving} onClick={(e) => handleSubmit(e as any, true)}>
                Save & Send
              </Button>
            </DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>

      {/* Send Invoice Dialog */}
      <Dialog
        open={!!sendInvoice}
        onOpenChange={(open) => !open && setSendInvoice(null)}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Send to Customer</DialogTitle>
            <DialogDescription>Share this document securely.</DialogDescription>
          </DialogHeader>
          {sendInvoice && (
            <DocumentActions key={sendInvoice.id} kind="invoice" id={sendInvoice.id} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
