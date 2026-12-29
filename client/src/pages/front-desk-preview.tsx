import { useEffect, useRef } from "react";
import { crm } from "@/lib/crm-api";

// Only the filtered open times may cross this boundary. Never send session
// credentials, work orders or customer information to the booking page.
export default function FrontDeskPreview() {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    let disposed = false;
    const onRequest = async (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.origin !== location.origin || event.source !== target ||
          event.data?.type !== "front-desk:read-availability") return;
      let slots: unknown = null;
      try {
        const result = await crm("front-desk/preview");
        slots = result.slots;
      } catch { /* Never fall back to fabricated times. */ }
      if (!disposed && target === frame.current?.contentWindow) {
        target.postMessage({ type: "front-desk:availability", slots }, location.origin);
      }
    };
    window.addEventListener("message", onRequest);
    return () => { disposed = true; window.removeEventListener("message", onRequest); };
  }, []);
  return <iframe ref={frame} title="Front Desk owner preview" style={{width:"100%",height:"100dvh",border:0,display:"block"}} allow="microphone" src="/book/?preview=owner" />;
}
