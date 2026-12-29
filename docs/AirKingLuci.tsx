"use client";

import { useEffect, useId, useRef, useState } from "react";

const CRM_ORIGIN = "https://air-king-crm.onrender.com";
const SOURCE = CRM_ORIGIN + "/book/?embed=contact";
const FIELD = '#service-request textarea[name="message"]';

// Place <AirKingLuci /> immediately before the contact page's .form-layout.
export function AirKingLuci() {
  const panelId = useId();
  const frame = useRef<HTMLIFrameElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<"inserted" | "manual" | null>(null);
  const [manualNote, setManualNote] = useState("");

  useEffect(() => {
    if (!open) return;
    let accepted = false;
    function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (accepted || !source || event.origin !== CRM_ORIGIN || event.source !== source) return;
      const data = event.data;
      // The embedded page sends this message only on its explicit transfer action.
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          data.type !== "airking:service-note" || typeof data.note !== "string" ||
          data.note.length > 650 || !data.note.trim()) return;

      accepted = true;
      const note = data.note.trim();
      const field = document.querySelector<HTMLTextAreaElement>(FIELD);
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      let inserted = false;
      if (field && setValue && field.value === "" && !field.readOnly &&
          !field.matches(":disabled") && (field.maxLength < 0 || field.maxLength >= note.length)) {
        // Let React observe the same bubbling input event as a hand-entered value.
        setValue.call(field, note);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        inserted = field.isConnected && field.value === note;
      }
      setManualNote(inserted ? "" : note);
      setResult(inserted ? "inserted" : "manual");
      setOpen(false);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [open]);

  useEffect(() => {
    if (open || !result) return;
    if (result === "inserted") {
      const form = document.getElementById("service-request");
      form?.scrollIntoView({ block: "start", behavior: "auto" });
      form?.querySelector<HTMLElement>("input:not([type=hidden]):enabled, textarea:enabled")
        ?.focus({ preventScroll: true });
    } else {
      toggle.current?.focus();
    }
  }, [open, result]);

  return (
    <section className="ak-luci-card" aria-label="Luci service assistant">
      <div className="ak-luci-row">
        <div className="ak-luci-intro">
          <strong>Need help describing the problem?</strong>
          <p>Talk or type with Luci, Air King’s virtual assistant. Review your note before adding it to the service form.</p>
        </div>
        <button type="button" ref={toggle} aria-expanded={open} aria-controls={panelId}
          onClick={() => {
            if (!open) {
              setResult(null);
              setManualNote("");
            }
            setOpen(!open);
          }}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            {open ? <path d="M6 6l12 12M18 6 6 18" /> : <>
              <rect x="9" y="2" width="6" height="13" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
            </>}
          </svg>
          {open ? "Close assistant" : "Talk to Luci"}
        </button>
      </div>
      <div id={panelId} hidden={!open}>
        {open && <iframe ref={frame} title="Talk to Luci about your service request"
          src={SOURCE} allow={`microphone ${CRM_ORIGIN}`} referrerPolicy="strict-origin" />}
      </div>
      <div role="status" aria-live="polite">
        {result === "inserted" && <p className="ak-luci-feedback">
          Your note is in the form below. Review it and finish the form to send your request.
        </p>}
        {result === "manual" && <div className="ak-luci-feedback">
          <strong>Copy this note and paste it into the service details.</strong>
          <p className="ak-luci-note">{manualNote}</p>
          Nothing was changed or submitted.
        </div>}
      </div>
      <style>{`
        .ak-luci-card{box-sizing:border-box;max-width:1220px;margin:0 auto 24px;padding:clamp(18px,3vw,28px);border:1px solid #dce5ef;border-top:4px solid #d39b24;border-radius:14px;background:#fff;color:#081d3a;line-height:1.5}
        .ak-luci-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:18px}
        .ak-luci-intro{flex:1 1 30rem}
        .ak-luci-intro strong{font-size:1.2rem}
        .ak-luci-intro p{margin:4px 0 0;font-size:1rem;color:#53657a}
        .ak-luci-row button{display:inline-flex;gap:9px;align-items:center;justify-content:center;min-height:48px;padding:12px 20px;border:0;border-radius:8px;background:#b71c32;color:white;font:inherit;font-weight:750;cursor:pointer}
        .ak-luci-row button:hover{background:#941426}
        .ak-luci-row button[aria-expanded=true]{background:#0d2b55}
        .ak-luci-row button:focus-visible{outline:3px solid #1769e0;outline-offset:4px}
        .ak-luci-card iframe{display:block;width:100%;height:clamp(420px,72vh,770px);margin-top:18px;border:0;border-radius:10px}
        .ak-luci-feedback{margin:16px 0 0;padding:14px 16px;background:#f3f7fc;border-radius:10px}
        .ak-luci-feedback .ak-luci-note{margin:10px 0;white-space:pre-wrap;overflow-wrap:anywhere;user-select:all}
        @media(max-width:560px){.ak-luci-row button{width:100%}}
      `}</style>
    </section>
  );
}

export default AirKingLuci;
