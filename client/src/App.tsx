import { lazy, Suspense } from "react";
import { useReviewAccess } from "@/lib/review-access";
import TextMessages from "@/pages/text-messages";
import CustomerDocument, { Unsubscribe } from "@/pages/customer-document";
import { Automations, Templates, Integrations, Replies } from "@/pages/communications";
import { Switch, Route, Router } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppShell } from "@/components/layout/app-shell";
import { AuthProvider, useAuth } from "@/context/auth-context";
import { canAccess, staffRoles } from "../../shared/access";
import { DataProvider } from "@/context/data-context";
import Login from "@/pages/login";
import Dashboard from "@/pages/dashboard";
import Customers from "@/pages/customers";
import CustomerDetail from "@/pages/customer-detail";
import Pricebook from "@/pages/pricebook";
import Quotes from "@/pages/quote-builder";
import NewHouseQuote from "@/pages/new-house-quote";
import Proposal from "@/pages/proposal";
import Schedule from "@/pages/schedule";
import CrownCare from "@/pages/crown-care";
import Invoices from "@/pages/invoices";
import InvoiceView from "@/pages/invoice-view";
import TimeClock from "@/pages/time-clock";
import Users from "@/pages/users";
import Referrals from "@/pages/referrals";
import Marketing from "@/pages/marketing";
import Expenses from "@/pages/expenses";
import Inventory from "@/pages/inventory";
import Leads from "@/pages/leads";
import NotFound from "@/pages/not-found";

const FrontDeskPreview = lazy(() => import("@/pages/front-desk-preview"));
const PersonalReview = lazy(() => import("@/pages/personal-review"));
function PrivateRoute() {
  const access = useReviewAccess();
  if (!access.allowed) return <div className="p-6" role="status">{access.pending ? "Checking access…" : "Private page unavailable."}</div>;
  return <Suspense fallback={<p className="p-6">Loading review…</p>}><PersonalReview account={access.account} key={access.account} /></Suspense>;
}

function InternalRouter() {
  const { profile } = useAuth();
  const can = (key: string) => canAccess(profile, key);
  return (
    <AppShell>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/air-king-review"><PrivateRoute /></Route>
        <Route path="/customers">{can("customers") ? <Customers /> : <AccessDenied />}</Route>
        <Route path="/leads">{can("leads") ? <Leads /> : <AccessDenied />}</Route>
        <Route path="/customers/:id">{can("customers") ? <CustomerDetail /> : <AccessDenied />}</Route>
        <Route path="/pricebook">{can("pricebook") ? <Pricebook /> : <AccessDenied />}</Route>
        <Route path="/quotes/new-house/:id">{can("quotes") && can("customers") ? <NewHouseQuote /> : <AccessDenied />}</Route>
        <Route path="/quotes/new-house">{can("quotes") && can("customers") ? <NewHouseQuote /> : <AccessDenied />}</Route>
        <Route path="/quotes">{can("quotes") ? <Quotes /> : <AccessDenied />}</Route>
        <Route path="/time-clock">{can("time_clock") ? <TimeClock /> : <AccessDenied />}</Route>
        <Route path="/schedule">{can("schedule") ? <Schedule /> : <AccessDenied />}</Route>
        <Route path="/crown-care">{can("memberships") ? <CrownCare /> : <AccessDenied />}</Route>
        <Route path="/invoices">{can("invoices") ? <Invoices /> : <AccessDenied />}</Route>
        <Route path="/referrals">{can("referrals") ? <Referrals /> : <AccessDenied />}</Route>
        <Route path="/marketing">{can("marketing") ? <Marketing /> : <AccessDenied />}</Route>
        <Route path="/expenses">{can("expenses") ? <Expenses /> : <AccessDenied />}</Route>
        <Route path="/expenses/job/:job">{can("expenses") ? <Expenses key="job-receipts" /> : <AccessDenied />}</Route>
        <Route path="/job-costing">{profile?.role === "owner" ? <Expenses key="job-costing" costingOnly /> : <AccessDenied />}</Route>
        <Route path="/inventory">{can("inventory") ? <Inventory /> : <AccessDenied />}</Route>
        <Route path="/automations">{can("automations") ? <Automations /> : <AccessDenied />}</Route>
        <Route path="/text-messages">{["communications", "customers", "quotes", "invoices", "schedule"].every(can) ? <TextMessages /> : <AccessDenied />}</Route>
        <Route path="/replies">{["communications", "customers", "quotes", "invoices", "schedule"].every(can) ? <Replies /> : <AccessDenied />}</Route>
        <Route path="/templates">{can("communications") ? <Templates /> : <AccessDenied />}</Route>
        <Route path="/integrations">{can("communications") ? <Integrations /> : <AccessDenied />}</Route>
        <Route path="/team">{profile?.role === "owner" ? <Users /> : <AccessDenied />}</Route>
        <Route component={NotFound} />
      </Switch>
    </AppShell>
  );
}

// Customer-facing routes render standalone — no internal sidebar,
// no admin nav, no access to other customer data. These are the
// pages linked to customers via the Send dialog.
function AppRouter() {
  const { profile } = useAuth();
  return (
    <Switch>
      <Route path="/front-desk-preview">{profile?.role === "owner" ? <Suspense fallback={<p>Opening Front Desk…</p>}><FrontDeskPreview /></Suspense> : <AccessDenied />}</Route>
      <Route path="/proposals/:id">{canAccess(profile,"quotes") ? <Proposal/> : <AccessDenied/>}</Route>
      <Route path="/invoices/view/:id">{canAccess(profile,"invoices") ? <InvoiceView/> : <AccessDenied/>}</Route>
      <Route>
        <InternalRouter />
      </Route>
    </Switch>
  );
}

function AccessDenied() { return <div className="p-8"><h1 className="text-xl font-bold">Access restricted</h1><p className="text-sm text-muted-foreground mt-2">Ask the owner to enable this area in Team permissions.</p></div>; }

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <Router hook={useHashLocation}>
            <Switch>
              <Route path="/customer/:token" component={CustomerDocument} />
              <Route path="/unsubscribe/:token" component={Unsubscribe} />
              <Route>
                <Gate />
              </Route>
            </Switch>
          </Router>
          <Toaster />
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function Gate() {
  const { session, profile, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    );
  }
  if (!session) return <Login />;
  if (!profile || !staffRoles.includes(profile.role)) return <AccessDenied/>;
  return (
    <DataProvider>
      <Router hook={useHashLocation}>
        <AppRouter />
      </Router>
    </DataProvider>
  );
}

export default App;
