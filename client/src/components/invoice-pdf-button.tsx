import { useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import type { InvoicePdfRecord } from "@/lib/invoice-pdf";

export function InvoicePdfButton({ invoice, compact = false }: { invoice: InvoicePdfRecord; compact?: boolean }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  async function download() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      const { downloadInvoicePdf } = await import("@/lib/invoice-pdf");
      await downloadInvoicePdf(invoice);
    } catch {
      toast({ title: "Could not download invoice PDF", description: "Try again, or open the invoice and use your browser’s print option.", variant: "destructive" });
    } finally {
      setBusy(false);
      working.current = false;
    }
  }
  return <Button
    type="button"
    variant={compact ? "ghost" : "outline"}
    size="sm"
    className={compact ? "text-[10px] h-7 px-2" : undefined}
    disabled={busy}
    onClick={download}
    aria-label="Download invoice PDF"
    data-testid={`button-download-invoice-${invoice.id}`}
  >
    <Download size={compact ? 11 : 14} className={compact ? "mr-1" : "mr-1.5"} />
    {busy ? "Preparing…" : compact ? "PDF" : "Download PDF"}
  </Button>;
}
