import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Building2,
  Gauge,
  Inbox,
  KeyRound,
  LogOut,
  Menu as MenuIcon,
  MousePointerClick,
  ScrollText,
  Send,
  Share2,
  ShieldCheck,
  Truck,
  Users,
} from "lucide-react";
import type { AdminAccessRequest } from "@shared/types";
import { Logo } from "@/components/domain";
import { cn, IconButton, Loading } from "@/components/ui";
import { api } from "@/lib/api";
import { useMe } from "@/lib/app";

interface NavEntry {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
  /** Aktiv også på disse undersidene */
  also?: string;
  count?: number;
}

function NavItem({ to, label, icon, end, also, count }: NavEntry) {
  const { pathname } = useLocation();
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          "flex h-7.5 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] transition-colors",
          isActive || (also && pathname.startsWith(also)) ? "bg-nav-active font-medium text-nav-ink" : "text-nav-ink-2 hover:bg-nav-hover hover:text-nav-ink",
        )
      }
    >
      <span className="shrink-0 text-nav-muted [&>svg]:size-4">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white tabular-nums">{count}</span> : null}
    </NavLink>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {title && <div className="px-2.5 pt-4 pb-1 text-[11px] font-semibold tracking-wide text-nav-muted uppercase">{title}</div>}
      {children}
    </div>
  );
}

function Sidebar({ email }: { email: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const requests = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => api<{ requests: AdminAccessRequest[] }>("/admin/access-requests") });
  const pending = (requests.data?.requests ?? []).filter((r) => r.status === "pending" || r.status === "approving").length;

  const logout = async () => {
    await api("/auth/logout", { method: "POST" });
    qc.clear();
    navigate("/login");
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 p-3.5">
        <Link to="/admin" className="flex min-w-0 items-center gap-2.5">
          <Logo withText={false} />
          <span className="min-w-0">
            <span className="block truncate text-[13.5px] font-semibold">Plattformadmin</span>
            <span className="block truncate text-[11.5px] text-nav-muted">{email}</span>
          </span>
        </Link>
      </div>
      <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 pb-3">
        <Group>
          <NavItem to="/admin" end label="Oversikt" icon={<Gauge />} />
        </Group>
        <Group title="Kunder">
          <NavItem to="/admin/kunder" label="Kunder" icon={<Building2 />} also="/admin/orgs/" />
          <NavItem to="/admin/brukere" label="Brukere" icon={<Users />} />
          <NavItem to="/admin/tilgang" label="Tilgangsforespørsler" icon={<Inbox />} count={pending} />
          <NavItem to="/admin/sameier" label="Sameier" icon={<KeyRound />} />
          <NavItem to="/admin/flytting" label="Flytting" icon={<Truck />} />
        </Group>
        <Group title="Salg">
          <NavItem to="/admin/utsendelser" label="Utsendelser" icon={<Send />} />
        </Group>
        <Group title="Drift">
          <NavItem to="/admin/drift" label="Drift" icon={<Activity />} />
          <NavItem to="/admin/bruk" label="AI-bruk" icon={<BarChart3 />} />
          <NavItem to="/admin/adferd" label="Adferd" icon={<MousePointerClick />} />
        </Group>
        <Group title="Sikkerhet">
          <NavItem to="/admin/sikkerhet" label="Innlogginger" icon={<ShieldCheck />} />
          <NavItem to="/admin/delinger" label="Delinger" icon={<Share2 />} />
          <NavItem to="/admin/logg" label="Admin-logg" icon={<ScrollText />} />
        </Group>
      </nav>
      <div className="flex flex-col gap-0.5 border-t border-nav-line p-2.5">
        <Link to="/" className="flex h-7.5 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] text-nav-ink-2 hover:bg-nav-hover hover:text-nav-ink">
          <ArrowLeftRight className="size-4 text-nav-muted" />
          Til arbeidsflaten
        </Link>
        <button onClick={logout} className="flex h-7.5 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] text-nav-ink-2 hover:bg-nav-hover hover:text-nav-ink">
          <LogOut className="size-4 text-nav-muted" />
          Logg ut
        </button>
      </div>
    </div>
  );
}

export function AdminLayout() {
  const me = useMe();
  const { pathname } = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => setNavOpen(false), [pathname]);

  if (me.isLoading) return <Loading />;
  if (me.error || !me.data) return <Navigate to={`/login?next=${encodeURIComponent("/admin")}`} replace />;
  if (!me.data.platformAdmin) {
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="text-[20px] font-semibold">Ingen tilgang</h1>
        <p className="mt-2 text-[14px] text-muted">Dette området er bare for plattformadministrator.</p>
        <Link to="/" className="mt-6 inline-block text-[13.5px] text-accent hover:underline">
          Tilbake
        </Link>
      </div>
    );
  }
  return (
    <div className="flex h-full overflow-hidden bg-bg">
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 w-[248px] shrink-0 border-r border-nav-line bg-nav text-nav-ink transition-transform lg:static lg:translate-x-0",
          navOpen ? "translate-x-0 shadow-pop" : "-translate-x-full",
        )}
      >
        <Sidebar email={me.data.user.email} />
      </aside>
      {navOpen && <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setNavOpen(false)} />}
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 lg:hidden">
          <IconButton label="Meny" onClick={() => setNavOpen(true)}>
            <MenuIcon className="size-5" />
          </IconButton>
          <Logo />
          <span className="text-[13px] text-muted">Admin</span>
        </div>
        <div className="@container min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
