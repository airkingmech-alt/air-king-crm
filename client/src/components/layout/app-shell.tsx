import { useReviewAccess } from "@/lib/review-access";
import { supabase } from "@/lib/supabase";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { crm } from "@/lib/crm-api";
import { canAccess } from "../../../../shared/access";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  LockKeyhole,
  Users,
  FileText,
  BookOpen,
  Calendar,
  Clock,
  Crown,
  Receipt,
  Wallet,
  Calculator,
  Menu,
  X,
  Sun,
  Moon,
  LogOut,
  UserCog,
  Gift,
  Megaphone,
  Package,
  Inbox,
  PhoneIncoming,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuth, type AppRole } from "@/context/auth-context";
import { AddressAttributionFooter } from "../address-attribution-footer";

const ROLE_LABELS: Record<AppRole, string> = {
  owner: "Owner",
  admin: "Admin",
  technician: "Technician",
  dispatcher: "Office / Dispatcher",
  member: "Member",
};

const navItems: {
  path: string;
  label: string;
  icon: any;
  ownerOnly?: boolean;
  permission?: string;
}[] = [
  { path: "/", label: "Dashboard", icon: LayoutDashboard },
  { path: "/air-king-review", label: "Air King Review", icon: LockKeyhole, ownerOnly: true },
  { path: "/customers", label: "Customers", icon: Users, permission: "customers" },
  { path: "/leads", label: "Leads", icon: Inbox, permission: "leads" },
  { path: "/quotes", label: "Quotes", icon: FileText, permission: "quotes" },
  { path: "/pricebook", label: "Pricebook", icon: BookOpen, permission: "pricebook" },
  { path: "/time-clock", label: "Time Clock", icon: Clock, permission: "time_clock" },
  { path: "/schedule", label: "Schedule", icon: Calendar, permission: "schedule" },
  { path: "/crown-care", label: "Crown Care", icon: Crown, permission: "memberships" },
  { path: "/invoices", label: "Invoices", icon: Receipt, permission: "invoices" },
  { path: "/expenses", label: "Expenses", icon: Wallet, permission: "expenses" },
  { path: "/job-costing", label: "Job Costing", icon: Calculator, ownerOnly: true },
  { path: "/referrals", label: "Coupons", icon: Gift, permission: "referrals" },
  { path: "/marketing", label: "Marketing", icon: Megaphone, permission: "marketing" },
  { path: "/inventory", label: "Inventory", icon: Package, permission: "inventory" },
  { path: "/automations", label: "Automations", icon: Calendar, permission: "automations" },
  { path: "/text-messages", label: "Text Messages", icon: Inbox, permission: "communications" },
  { path: "/templates", label: "Templates", icon: FileText, permission: "communications" },
  { path: "/integrations", label: "Integrations", icon: UserCog, permission: "communications" },
  { path: "/team", label: "Team", icon: UserCog, ownerOnly: true },
];

export function AirKingLogo({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <svg
        width="32"
        height="32"
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-label="Air King logo"
      >
        {/* Crown */}
        <path
          d="M6 16L10 8L14 14L20 6L26 14L30 8L34 16L34 20L6 20L6 16Z"
          fill="#D4A53A"
        />
        <circle cx="10" cy="7" r="2" fill="#D4A53A" />
        <circle cx="20" cy="5" r="2" fill="#D4A53A" />
        <circle cx="30" cy="7" r="2" fill="#D4A53A" />
        {/* Text "AK" */}
        <text
          x="20"
          y="33"
          textAnchor="middle"
          fontSize="12"
          fontWeight="800"
          fill="#DC2626"
          fontFamily="system-ui, sans-serif"
        >
          AK
        </text>
        {/* Base oval */}
        <ellipse
          cx="20"
          cy="37"
          rx="12"
          ry="1.5"
          fill="#D4A53A"
          opacity="0.6"
        />
      </svg>
      <div className="flex flex-col leading-none">
        <span className="text-sm font-extrabold tracking-tight text-white">
          AIR KING
        </span>
        <span className="text-[10px] font-medium text-sky-300/80 tracking-wide">
          MECHANICAL SERVICES
        </span>
      </div>
    </div>
  );
}

type LuciNotice = { id: string; created_at: string; service_type: string | null };

function LuciAlerts() {
  const { profile } = useAuth();
  if (!profile || !canAccess(profile, "leads")) return null;
  const scope = profile.company_id + ":" + profile.id;
  return <LuciInbox key={scope} scope={scope} company={profile.company_id} />;
}

function LuciInbox({scope, company}: {scope: string; company: string}) {
  const client = useQueryClient();
  const storageKey = "airking:luci:read:" + scope;
  const [seen, setSeen] = useState<string[]>(() => {
    try {
      const ids = JSON.parse(localStorage.getItem(storageKey) || "[]");
      return Array.isArray(ids) ? ids.slice(0, 100) : [];
    } catch { return []; }
  });
  const {data = []} = useQuery<LuciNotice[]>({
    queryKey: ["luci-alerts", scope],
    refetchInterval: 20000,
    refetchOnWindowFocus: "always",
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("leads")
        .select("id,created_at,service_type").eq("company_id", company).is("archived_at",null)
        .eq("status","new").eq("source","phone").like("source_ref","retell:%")
        .gte("created_at", new Date(Date.now() - 86400000).toISOString())
        .order("created_at", {ascending:false}).limit(100);
      if (error) throw error;
      return (data || []) as LuciNotice[];
    },
  });
  const fresh = data.filter(row => !seen.includes(row.id));
  if (!fresh.length) return null;
  const urgent = fresh.some(row => row.service_type?.startsWith("URGENT"));
  const dismiss = () => {
    const ids = data.map(row => row.id);
    setSeen(ids);
    try { localStorage.setItem(storageKey, JSON.stringify(ids)); } catch { /* session only */ }
  };
  return (
    <div role={urgent ? "alert" : "status"} className={cn(
      "flex shrink-0 items-center gap-2 px-4 py-2 text-sm text-white",
      urgent ? "bg-red-800" : "bg-sky-900"
    )}>
      <PhoneIncoming size={17} aria-hidden="true" />
      <Link href="/leads" className="flex-1 hover:underline" onClick={() => {
        void client.invalidateQueries({queryKey:["leads",company]});
      }}>
        <strong>{urgent ? "Urgent · " : ""}{fresh.length === 1 ? "A call came in" : fresh.length + " calls came in"}</strong>
        {" · Luci · View leads"}
      </Link>
      <button aria-label="Dismiss call alerts on this device" className="p-2" onClick={dismiss}><X size={16}/></button>
    </div>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const [location] = useLocation();
  const { profile, signOut } = useAuth();

  const review = useReviewAccess();
  const canReadReplies = ["communications", "customers", "quotes", "invoices", "schedule"].every(feature => canAccess(profile, feature));
  const {data: replies = []} = useQuery({
    queryKey: ["sms-replies", profile?.company_id], queryFn: () => crm("crm/replies"),
    enabled: canReadReplies, refetchInterval: 15000,
  });
  const name = profile?.full_name || "User";
  const initials =
    name
      .split(" ")
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "U";
  const roleLabel = ROLE_LABELS[profile?.role ?? "member"];

  return (
    <aside className="flex h-full w-64 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex items-center justify-between px-5 py-4 border-b border-sidebar-border">
        <AirKingLogo />
        <button
          className="lg:hidden text-sidebar-foreground/60 hover:text-sidebar-foreground"
          onClick={onNavigate}
          aria-label="Close menu"
        >
          <X size={20} />
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {navItems
          .filter((item) => (item.path !== "/air-king-review" || review.allowed) && (item.path !== "/text-messages" || canReadReplies) && (!item.ownerOnly || profile?.role === "owner") && (profile?.role === "owner" || !item.permission || profile?.permissions?.[item.permission] !== false))
          .map((item) => {
            const Icon = item.icon;
            const active =
              location === item.path ||
              (item.path !== "/" && location.startsWith(item.path));
            return (
              <Link
                key={item.path}
                href={item.path}
                onClick={onNavigate}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors",
                  active
                    ? "bg-sidebar-primary text-sidebar-primary-foreground"
                    : "text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent",
                )}
              >
                <Icon size={18} strokeWidth={2} />
                {item.label}
                {item.path === "/text-messages" && replies.length > 0 && <span aria-label={`${replies.length}${replies.length === 100 ? "+" : ""} unread text replies`} className="ml-auto rounded-full bg-sky-600 px-2 py-0.5 text-xs text-white">{replies.length}{replies.length === 100 ? "+" : ""}</span>}
              </Link>
            );
          })}
      </nav>

      <div className="px-3 py-4 border-t border-sidebar-border">
        <div className="flex items-center gap-3 px-3 py-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-sky-500 text-white text-sm font-bold">
            {initials}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-white truncate">{name}</p>
            <p className="text-xs text-sidebar-foreground/60">{roleLabel}</p>
          </div>
          <button
            onClick={() => signOut()}
            className="text-sidebar-foreground/50 hover:text-white transition-colors"
            aria-label="Sign out"
            data-testid="button-logout"
            title="Sign out"
          >
            <LogOut size={18} />
          </button>
        </div>
      </div>
    </aside>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);

  const toggleDarkMode = () => {
    setDarkMode(!darkMode);
    document.documentElement.classList.toggle("dark");
  };

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Desktop sidebar */}
      <div className="hidden lg:flex">
        <Sidebar />
      </div>

      {/* Mobile sidebar */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-black/50"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="absolute left-0 top-0 h-full">
            <Sidebar onNavigate={() => setMobileNavOpen(false)} />
          </div>
        </div>
      )}

      {/* Main content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top bar */}
        <header className="flex items-center justify-between px-4 py-3 border-b border-border bg-card/50 backdrop-blur-sm z-10">
          <button
            className="lg:hidden text-foreground"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open menu"
          >
            <Menu size={22} />
          </button>
          <div className="flex-1 lg:flex hidden">
            <p className="text-sm text-muted-foreground">
              {new Date().toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleDarkMode}
              aria-label="Toggle theme"
              data-testid="button-theme-toggle"
            >
              {darkMode ? <Sun size={18} /> : <Moon size={18} />}
            </Button>
            <Link href="/quotes">
              <Button
                size="sm"
                className="bg-primary text-primary-foreground hover:bg-primary/90"
                data-testid="button-new-quote"
              >
                <FileText size={16} className="mr-1.5" />
                New Quote
              </Button>
            </Link>
          </div>
        </header>

        <LuciAlerts />
        {/* Page content */}
        <main className="flex-1 overflow-y-auto">{children}</main>
        <AddressAttributionFooter />
      </div>
    </div>
  );
}
