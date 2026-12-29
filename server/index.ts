import { registerFrontDesk } from "./crm/front-desk";
import { registerExpenses } from "./crm/expenses";
import { registerLaborDescription } from "./crm/labor-description";
import { registerAddressAutocomplete } from "./crm/address-autocomplete";
import "dotenv/config";
import express, { Response, NextFunction } from 'express';
import type { Request } from 'express';
import { registerCrm } from "./crm/routes";
import { registerMarketing } from "./crm/marketing";
import { registerTimeClock } from "./crm/time-clock";
import { registerScheduling } from "./crm/scheduling";
import { registerEquipmentAnalysis } from "./crm/equipment-analysis";
import { registerCrownCare } from "./crm/crown-care";
import { registerReports } from "./crm/reports";
import { registerInventory } from "./crm/inventory";
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import { createServer } from "node:http";

const app = express();
const httpServer = createServer(app);
app.set("trust proxy", 1);

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

app.use(
  express.json({
    limit: '15mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.urlencoded({ extended: false }));

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path.replace(/(documents|unsubscribe)\/[^/]+/, "$1/[redacted]")} ${res.statusCode} in ${duration}ms`;


      log(logLine);
    }
  });

  next();
});

(async () => {
  registerCrm(app);
  registerFrontDesk(app);
  registerMarketing(app);
  registerInventory(app);
  registerExpenses(app);
  registerTimeClock(app);
  registerScheduling(app);
  registerEquipmentAnalysis(app);
  registerLaborDescription(app);
  registerAddressAutocomplete(app);
  registerCrownCare(app);
  registerReports(app);
  await registerRoutes(httpServer, app);

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    // JSON parser errors can include the submitted body. Never log or echo typed
    // addresses, even when an autocomplete request is malformed before its handler.
    const addressRequest = _req.path.toLowerCase().replace(/\/+$/, "") === "/api/crm/customers/address-suggestions";
    const message = addressRequest ? "Address suggestions are unavailable. Enter the address manually." : err.message || "Internal Server Error";

    if (_req.path.toLowerCase().startsWith("/api/public/front-desk")) {
      if (res.headersSent) return next(err);
      return res.status(status).json({ error: "Unable to read your request. Please try again." });
    }
    if (addressRequest) console.error("Address suggestion request failed:", status);
    else console.error("Internal Server Error:", err);

    if (res.headersSent) {
      return next(err);
    }

    return res.status(status).json({ message });
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  httpServer.listen(
    {
      port,
      host: "0.0.0.0",
      reusePort: true,
    },
    () => {
      log(`serving on port ${port}`);
    },
  );
})();
