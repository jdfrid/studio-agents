import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { trackEvent, trackVideoCreated } from "./analytics.js";
import { AuthProvider, useAuth } from "./AuthContext.js";
import { LandingPage } from "./LandingPage.js";
import { AboutPage, ContactPage, LegalPage, PricingPage } from "./SitePages.js";
import { BrandLockup } from "./BrandLockup.js";
import { applySeo, defaultSeo } from "./seo.js";
import { PRODUCT_NAME } from "@studio/shared";
import type { ProjectRunView } from "./types.js";
import { LanguageSwitcher } from "./i18n/LanguageSwitcher.js";
import { WhatsNewDialog } from "./WhatsNewDialog.js";
import { peekPendingBrief } from "./pendingBrief.js";
import {
  WHATS_NEW_ENTRIES,
  WHATS_NEW_STORAGE_KEY,
  entriesSince,
  readReopenEnabled,
  readStoredDate,
  storageKeyFor,
  todayStamp,
  writeReopenEnabled,
  writeStoredDate,
  type WhatsNewEntry
} from "./whatsNew.js";

// Signed-in screens load on demand so visitors of the landing page download less JavaScript.
const Dashboard = lazy(() => import("./Dashboard.js").then((m) => ({ default: m.Dashboard })));
const CreateVideoForm = lazy(() => import("./CreateVideoForm.js").then((m) => ({ default: m.CreateVideoForm })));
const RunView = lazy(() => import("./RunView.js").then((m) => ({ default: m.RunView })));
const BrandPage = lazy(() => import("./BrandPage.js").then((m) => ({ default: m.BrandPage })));
const AutomationPage = lazy(() => import("./AutomationPage.js").then((m) => ({ default: m.AutomationPage })));
const DistributionPage = lazy(() => import("./DistributionPage.js").then((m) => ({ default: m.DistributionPage })));

type AppView =
  | "landing"
  | "dashboard"
  | "create"
  | "run"
  | "distribution"
  | "brand"
  | "automation"
  | "about"
  | "contact"
  | "terms"
  | "privacy"
  | "legal"
  | "pricing";

type AppLocation = {
  view: AppView;
  runId: string | null;
  fromRunId?: string | null;
  fromAutomation?: boolean;
};

function parseLocation(): AppLocation {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const fromRunId = new URLSearchParams(window.location.search).get("from");
  const fromAutomation = fromRunId === "automation";
  if (path.startsWith("/runs/")) {
    const id = path.slice("/runs/".length).split("/")[0] ?? "";
    if (id) return { view: "run", runId: id, fromAutomation };
  }
  if (path === "/create") return { view: "create", runId: null, fromRunId };
  if (path === "/brand") return { view: "brand", runId: null };
  if (path === "/automation") return { view: "automation", runId: null };
  if (path.startsWith("/distribution")) return { view: "distribution", runId: fromRunId };
  if (path === "/about") return { view: "about", runId: null };
  if (path === "/contact") return { view: "contact", runId: null };
  if (path === "/terms") return { view: "terms", runId: null };
  if (path === "/privacy") return { view: "privacy", runId: null };
  if (path === "/legal") return { view: "legal", runId: null };
  if (path === "/pricing") return { view: "pricing", runId: null };
  return { view: "landing", runId: null };
}

function pathFor(loc: AppLocation): string {
  if (loc.view === "run" && loc.runId) {
    return loc.fromAutomation ? `/runs/${loc.runId}?from=automation` : `/runs/${loc.runId}`;
  }
  if (loc.view === "create") return loc.fromRunId ? `/create?from=${encodeURIComponent(loc.fromRunId)}` : "/create";
  if (loc.view === "brand") return "/brand";
  if (loc.view === "automation") return "/automation";
  if (loc.view === "distribution") {
    const run = loc.runId ? `?from=${encodeURIComponent(loc.runId)}` : "";
    return `/distribution${run}`;
  }
  if (loc.view === "about") return "/about";
  if (loc.view === "contact") return "/contact";
  if (loc.view === "terms") return "/terms";
  if (loc.view === "privacy") return "/privacy";
  if (loc.view === "legal") return "/legal";
  if (loc.view === "pricing") return "/pricing";
  return "/";
}

function AppShell() {
  const { t } = useTranslation();
  const { t: st } = useTranslation("site");
  const { user, logout } = useAuth();
  const initial = parseLocation();
  const [view, setView] = useState<AppView>(initial.view);
  const [runId, setRunId] = useState<string | null>(initial.runId);
  const [fromRunId, setFromRunId] = useState<string | null>(initial.fromRunId ?? null);
  const [fromAutomation, setFromAutomation] = useState(Boolean(initial.fromAutomation));
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [whatsNewSinceVisit, setWhatsNewSinceVisit] = useState(false);
  const [whatsNewEntries, setWhatsNewEntries] = useState<WhatsNewEntry[]>([]);
  const [showWhatsNewReopen, setShowWhatsNewReopen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);

  const navigate = useCallback((next: AppLocation, mode: "push" | "replace" = "push") => {
    setView(next.view);
    setRunId(next.runId);
    setFromRunId(next.fromRunId ?? null);
    setFromAutomation(Boolean(next.fromAutomation));
    const path = pathFor({ ...next, fromRunId: next.fromRunId ?? null, fromAutomation: next.fromAutomation });
    const current = `${window.location.pathname}${window.location.search}`;
    if (path !== current) {
      if (mode === "replace") window.history.replaceState(next, "", path);
      else window.history.pushState(next, "", path);
    }
  }, []);

  const goPublic = useCallback(
    (path: string) => {
      if (path === "/") {
        navigate({ view: user ? "dashboard" : "landing", runId: null });
        return;
      }
      const map: Record<string, AppView> = {
        "/about": "about",
        "/contact": "contact",
        "/terms": "terms",
        "/privacy": "privacy",
        "/legal": "legal",
        "/pricing": "pricing"
      };
      navigate({ view: map[path] ?? "landing", runId: null });
    },
    [navigate, user]
  );

  useEffect(() => {
    function onPopState(event: PopStateEvent) {
      const state = event.state as AppLocation | null;
      if (state?.view) {
        setView(state.view);
        setRunId(state.runId);
        setFromRunId(state.fromRunId ?? null);
        return;
      }
      const loc = parseLocation();
      setView(loc.view);
      setRunId(loc.runId);
      setFromRunId(loc.fromRunId ?? null);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // A visitor who typed an idea on the landing page goes straight to the create form after signing in.
  useEffect(() => {
    if (!user || !peekPendingBrief()) return;
    if (view === "create" || view === "run") return;
    navigate({ view: user.canCreateVideo ? "create" : "pricing", runId: null }, "replace");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    if (view === "distribution" && user && user.role !== "ADMIN") {
      navigate({ view: "dashboard", runId: null }, "replace");
    }
  }, [navigate, user, view]);

  useEffect(() => {
    function onDocClick(event: MouseEvent) {
      if (!accountRef.current?.contains(event.target as Node)) setAccountOpen(false);
    }
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  useEffect(() => {
    if (!user) {
      setWhatsNewOpen(false);
      return;
    }
    setShowWhatsNewReopen(readReopenEnabled(user.id));
    const unseen = entriesSince(readStoredDate(storageKeyFor(WHATS_NEW_STORAGE_KEY, user.id)));
    if (unseen.length === 0) return;
    setWhatsNewEntries(unseen);
    setWhatsNewSinceVisit(true);
    setWhatsNewOpen(true);
  }, [user?.id]);

  const closeWhatsNew = useCallback(() => {
    if (user) {
      writeStoredDate(storageKeyFor(WHATS_NEW_STORAGE_KEY, user.id), todayStamp());
      writeReopenEnabled(user.id);
    }
    setShowWhatsNewReopen(true);
    setWhatsNewOpen(false);
  }, [user]);

  const openWhatsNew = useCallback(() => {
    setWhatsNewEntries(WHATS_NEW_ENTRIES);
    setWhatsNewSinceVisit(false);
    setWhatsNewOpen(true);
  }, []);

  useEffect(() => {
    const path = pathFor({ view, runId });
    if (view === "about") applySeo({ title: `${st("about.title")} | ${PRODUCT_NAME}`, description: st("about.lead"), path });
    else if (view === "contact") applySeo({ title: `${st("contact.title")} | ${PRODUCT_NAME}`, description: st("contact.lead"), path });
    else if (view === "terms") applySeo({ title: `${st("legal.terms.title")} | ${PRODUCT_NAME}`, description: st("legal.terms.updated"), path });
    else if (view === "privacy") applySeo({ title: `${st("legal.privacy.title")} | ${PRODUCT_NAME}`, description: st("legal.privacy.updated"), path });
    else if (view === "legal") applySeo({ title: `${st("legal.commercial.title")} | ${PRODUCT_NAME}`, description: st("legal.commercial.updated"), path });
    else if (view === "pricing") applySeo({ title: `${t("landing.plans.title")} | ${PRODUCT_NAME}`, description: st("pricing.checkoutLead"), path });
    else applySeo({ ...defaultSeo, path: path === "/" ? "/" : path });
  }, [st, t, view, runId]);

  const publicContent = view === "about" || view === "contact" || view === "terms" || view === "privacy" || view === "legal" || view === "pricing";
  if (publicContent) {
    if (view === "about") return <AboutPage onNavigate={goPublic} />;
    if (view === "contact") return <ContactPage onNavigate={goPublic} />;
    if (view === "terms") return <LegalPage kind="terms" onNavigate={goPublic} />;
    if (view === "privacy") return <LegalPage kind="privacy" onNavigate={goPublic} />;
    if (view === "legal") return <LegalPage kind="commercial" onNavigate={goPublic} />;
    return <PricingPage onNavigate={goPublic} />;
  }

  if (!user) return <LandingPage onNavigate={goPublic} />;

  const appView = view === "landing" ? "dashboard" : view;

  return (
    <div className={`layout saas-layout${appView === "create" ? " saas-layout--create" : ""}`}>
      <header className="saas-header">
        <button
          type="button"
          className="brand-lockup"
          onClick={() => navigate({ view: "dashboard", runId: null })}
          aria-label={t("shell.homeLabel")}
        >
          <BrandLockup tagline={t("common.brandTagline")} />
        </button>
        <nav className="saas-nav" aria-label={t("shell.primaryNav")}>
          <button
            type="button"
            className={appView === "dashboard" ? "nav-active" : ""}
            aria-label={t("shell.myVideos")}
            onClick={() => navigate({ view: "dashboard", runId: null })}
          >
            <span className="nav-icon" aria-hidden>▦</span>
            <span className="nav-label">{t("shell.myVideos")}</span>
          </button>
          <button
            type="button"
            className={appView === "create" ? "nav-active" : ""}
            aria-label={t("shell.newCreation")}
            onClick={() => navigate({ view: user.canCreateVideo ? "create" : "pricing", runId: null })}
          >
            <span className="nav-icon" aria-hidden>＋</span>
            <span className="nav-label">{t("shell.newCreation")}</span>
          </button>
          <button
            type="button"
            className={appView === "brand" ? "nav-active" : ""}
            aria-label={t("shell.brand")}
            onClick={() => navigate({ view: "brand", runId: null })}
          >
            <span className="nav-icon" aria-hidden>◆</span>
            <span className="nav-label">{t("shell.brand")}</span>
          </button>
          <button
            type="button"
            className={appView === "automation" ? "nav-active" : ""}
            aria-label={t("shell.automation")}
            onClick={() => navigate({ view: "automation", runId: null })}
          >
            <span className="nav-icon" aria-hidden>⟳</span>
            <span className="nav-label">{t("shell.automation")}</span>
          </button>
        </nav>
        <div className="header-user">
          {showWhatsNewReopen ? (
            <button
              type="button"
              className="whats-new-reopen"
              onClick={openWhatsNew}
              title={t("whatsNew.reopen")}
              aria-label={t("whatsNew.reopen")}
            >
              <span aria-hidden>✦</span>
            </button>
          ) : null}
          <LanguageSwitcher compact />
          <span className="header-user-email">{user.email}</span>
          <button type="button" className="link-btn" onClick={() => void logout()}>
            {t("shell.logout")}
          </button>
          <div className="header-account" ref={accountRef}>
            <button
              type="button"
              className="header-account-trigger"
              aria-haspopup="menu"
              aria-expanded={accountOpen}
              aria-label={t("shell.accountMenu")}
              onClick={() => setAccountOpen((open) => !open)}
            >
              {user.avatarUrl && !avatarFailed ? (
                <img src={user.avatarUrl} alt="" className="avatar" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} />
              ) : (
                <span className="avatar avatar-fallback" aria-hidden>
                  {(user.name || user.email || "P").slice(0, 1).toUpperCase()}
                </span>
              )}
            </button>
            {accountOpen ? (
              <div className="header-account-menu" role="menu">
                <span className="header-user-email">{user.email}</span>
                {showWhatsNewReopen ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAccountOpen(false);
                      openWhatsNew();
                    }}
                  >
                    {t("whatsNew.reopen")}
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountOpen(false);
                    void logout();
                  }}
                >
                  {t("shell.logout")}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <main>
        <Suspense fallback={<p className="muted">…</p>}>
        {appView === "dashboard" && (
          <Dashboard
            onNewVideo={() => {
              navigate({ view: user.canCreateVideo ? "create" : "pricing", runId: null });
            }}
            onOpenRun={(id) => navigate({ view: "run", runId: id })}
            onRemixRun={(id) => {
              if (user.canCreateVideo) navigate({ view: "create", runId: null, fromRunId: id });
              else navigate({ view: "pricing", runId: null });
            }}
            onContact={() => navigate({ view: "contact", runId: null })}
            onBrand={() => navigate({ view: "brand", runId: null })}
            onPricing={() => navigate({ view: "pricing", runId: null })}
          />
        )}
        {appView === "create" && (
          <CreateVideoForm
            key={fromRunId ?? "new"}
            sourceRunId={fromRunId}
            onCreated={(run: ProjectRunView) => {
              trackVideoCreated(user?.id, { free_videos_left: user?.freeVideosRemaining });
              navigate({ view: "run", runId: run.id });
            }}
            onCancel={() => navigate({ view: "dashboard", runId: null })}
            onNeedCredits={() => {
              trackEvent("paywall_hit");
              navigate({ view: "pricing", runId: null });
            }}
          />
        )}
        {appView === "run" && runId ? (
          <RunView
            runId={runId}
            onBack={() =>
              navigate({
                view: fromAutomation ? "automation" : "dashboard",
                runId: null
              })
            }
            onRemix={() => {
              if (user.canCreateVideo) navigate({ view: "create", runId: null, fromRunId: runId });
              else navigate({ view: "pricing", runId: null });
            }}
            canRemix
            canDistribute={user.role === "ADMIN"}
            onDistribute={() => navigate({ view: "distribution", runId: runId })}
            onOpenRun={(id) => navigate({ view: "run", runId: id, fromAutomation })}
            onContact={() => navigate({ view: "contact", runId: null })}
            fromAutomation={fromAutomation}
          />
        ) : null}
        {appView === "brand" ? <BrandPage /> : null}
        {appView === "automation" ? (
          <AutomationPage
            onOpenRun={(id) => navigate({ view: "run", runId: id, fromAutomation: true })}
          />
        ) : null}
        {appView === "distribution" && user.role === "ADMIN" ? <DistributionPage sourceRunId={runId} /> : null}
        </Suspense>
      </main>
      <WhatsNewDialog
        open={whatsNewOpen}
        entries={whatsNewEntries}
        sinceLastVisit={whatsNewSinceVisit}
        onClose={closeWhatsNew}
      />
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
