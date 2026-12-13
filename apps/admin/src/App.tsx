import { useEffect, useState } from "react";
import { apiGet, apiPost, authLoginUrl, isQuotaErrorMessage } from "./api.js";
import { STAGE_LABELS, StageOutputView } from "./StageOutputs.js";
import { StageErrorView } from "./StageErrorView.js";
import { BriefQuickEditor, StageEditor, StageUploadControls } from "./StageEditor.js";
import { AdminDashboardPanel, AdminUsersPanel, AdminSettingsPanel } from "./AdminPanels.js";
import { CostLedger, type CostLedgerResponse } from "./CostLedger.js";
import { CostIndicator } from "./CostIndicator.js";
import { RunsLogMatrix } from "./RunsLogMatrix.js";
import { CreativeCatalogPanel } from "./CreativeCatalogPanel.js";
import { ServicesPanel } from "./ServicesPanel.js";
import { ServiceStatusPanel } from "./ServiceStatusPanel.js";
import { CustomersPanel } from "./CustomersPanel.js";
import { RunPublicLink } from "./RunPublicLink.js";
import type { ArtifactRow, ProjectRunView, RunSummary, StageName } from "./types.js";
import {
  STAGE_ORDER,
  estimateRunCost,
  getRenderProfile,
  profileToProductionCostConfig,
  statusLabelHe,
  type ProductionCostConfig,
  type RenderProfileId,
  type UserView
} from "@studio/shared";

type AppView = "runs" | "users" | "customers" | "log" | "services" | "vendors" | "settings" | "catalog";

const ADMIN_AUTH_ERRORS: Record<string, string> = {
  invalid_email: "כתובת המייל לא תקינה.",
  invalid_password: "הסיסמה חייבת להיות לפחות 8 תווים.",
  invalid_credentials: "מייל או סיסמה שגויים.",
  use_google: "החשבון הזה נוצר עם Google. היכנסו דרך Google.",
  rate_limited: "יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.",
  mail_not_configured: "שליחת המייל לא מוגדרת בשרת.",
  otp_invalid: "הקוד שגוי.",
  otp_expired: "הקוד פג. בקשו קוד חדש.",
  mail_failed: "לא הצלחנו לשלוח את המייל."
};

function adminAuthMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : "";
  return ADMIN_AUTH_ERRORS[raw] ?? "הכניסה נכשלה. נסו שוב.";
}

function AdminLogin({ onAuthed }: { onAuthed: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start() {
    setBusy(true);
    setError("");
    try {
      await apiPost("/auth/email/start", { email, password, locale: "he" });
      setCodeSent(true);
    } catch (err) {
      setError(adminAuthMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError("");
    try {
      const user = await apiPost<UserView>("/auth/email/verify", { email, code });
      if (user.role !== "ADMIN") {
        await apiPost("/auth/logout").catch(() => undefined);
        setError("נדרשת הרשאת מנהל.");
        return;
      }
      onAuthed();
    } catch (err) {
      setError(adminAuthMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-login">
      <h1>Reelmino Admin</h1>
      <p>נדרשת הרשאת מנהל.</p>
      <form
        className="admin-login-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (codeSent) void verify();
          else void start();
        }}
      >
        <label>
          אימייל
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            disabled={busy || codeSent}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        {codeSent ? (
          <label>
            קוד בן 6 ספרות
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              value={code}
              disabled={busy}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            />
          </label>
        ) : (
          <label>
            סיסמה
            <input
              type="password"
              autoComplete="current-password"
              minLength={8}
              required
              value={password}
              disabled={busy}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        )}
        {codeSent ? <p className="muted">שלחנו קוד למייל. בדקו גם בספאם.</p> : null}
        {error ? <p className="error-inline">{error}</p> : null}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "עובדים על זה…" : codeSent ? "אישור וכניסה" : "שלחו קוד למייל"}
        </button>
      </form>
      {codeSent ? (
        <button
          type="button"
          className="link-btn"
          disabled={busy}
          onClick={() => {
            setCodeSent(false);
            setCode("");
            setError("");
          }}
        >
          מייל אחר
        </button>
      ) : null}
      <p className="admin-login-or">או</p>
      <a className="primary" href={authLoginUrl()}>
        התחבר עם Google
      </a>
    </div>
  );
}

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [run, setRun] = useState<(ProjectRunView & { actualTotalNis?: number }) | null>(null);
  const [artifacts, setArtifacts] = useState<ArtifactRow[]>([]);
  const [costConfig, setCostConfig] = useState<ProductionCostConfig | null>(null);
  const [costLedger, setCostLedger] = useState<CostLedgerResponse | null>(null);
  const [view, setView] = useState<AppView>("runs");

  useEffect(() => {
    void apiGet<UserView>("/auth/me")
      .then((u) => setAuthed(u.role === "ADMIN"))
      .catch(() => setAuthed(false));
    void apiGet<{ config: ProductionCostConfig }>("/admin/config/cost")
      .then((r) => setCostConfig(r.config))
      .catch(() => setCostConfig(null));
  }, []);

  async function refreshRuns() {
    setRuns(await apiGet<RunSummary[]>("/admin/runs"));
  }

  async function refreshRun(id: string) {
    if (!id) return;
    setRun(await apiGet(`/admin/runs/${id}`));
    setArtifacts(await apiGet(`/runs/${id}/artifacts`));
    try {
      setCostLedger(await apiGet(`/admin/runs/${id}/cost-events`));
    } catch {
      setCostLedger(null);
    }
  }

  useEffect(() => {
    if (authed) void refreshRuns();
  }, [authed]);

  useEffect(() => {
    if (selectedId && authed) void refreshRun(selectedId);
    const t = window.setInterval(() => {
      if (selectedId) void refreshRun(selectedId);
    }, 5000);
    return () => window.clearInterval(t);
  }, [selectedId, authed]);

  if (authed === null) return <p className="muted">טוען…</p>;
  if (!authed) {
    return (
      <AdminLogin onAuthed={() => setAuthed(true)} />
    );
  }

  const renderProfileId = (run?.brief as { renderProfile?: RenderProfileId })?.renderProfile ?? null;

  return (
    <div className="layout">
      <header>
        <h1>Reelmino — ניהול</h1>
        <nav className="app-nav">
          <button type="button" className={view === "runs" ? "nav-active" : ""} onClick={() => setView("runs")}>
            ריצות
          </button>
          <button type="button" className={view === "users" ? "nav-active" : ""} onClick={() => setView("users")}>
            משתמשים
          </button>
          <button type="button" className={view === "customers" ? "nav-active" : ""} onClick={() => setView("customers")}>
            לקוחות משלמים
          </button>
          <button type="button" className={view === "log" ? "nav-active" : ""} onClick={() => setView("log")}>
            לוג עלויות
          </button>
          <button type="button" className={view === "vendors" ? "nav-active" : ""} onClick={() => setView("vendors")}>
            מצב ספקים
          </button>
          <button type="button" className={view === "services" ? "nav-active" : ""} onClick={() => setView("services")}>
            שירותים
          </button>
          <button type="button" className={view === "settings" ? "nav-active" : ""} onClick={() => setView("settings")}>
            הגדרות
          </button>
          <button type="button" className={view === "catalog" ? "nav-active" : ""} onClick={() => setView("catalog")}>
            שדות ואפשרויות
          </button>
        </nav>
      </header>
      <AdminDashboardPanel />
      {view === "vendors" ? (
        <ServiceStatusPanel />
      ) : view === "services" ? (
        <ServicesPanel />
      ) : view === "catalog" ? (
        <CreativeCatalogPanel />
      ) : view === "settings" ? (
        <AdminSettingsPanel />
      ) : view === "log" ? (
        <RunsLogMatrix onSelectRun={(id) => { setSelectedId(id); setView("runs"); }} />
      ) : view === "users" ? (
        <AdminUsersPanel />
      ) : view === "customers" ? (
        <CustomersPanel />
      ) : (
        <main className="admin-main">
          <section className="panel">
            <h2>ריצות</h2>
            <button onClick={() => void refreshRuns()}>רענון</button>
            <ul className="runs-list">
              {runs.map((r) => (
                <li key={r.id} className={r.id === selectedId ? "selected" : ""} onClick={() => setSelectedId(r.id)}>
                  <strong>{r.title}</strong>
                  <RunPublicLink runId={r.id} />
                  <span>{r.userEmail ?? "—"}</span>
                  <span>{statusLabelHe(r.status)}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="panel">
            {!run && <p className="muted">בחר ריצה</p>}
            {run && (
              <>
                <h2>{run.brief.title}</h2>
                <RunPublicLink runId={run.id} />
                {costConfig && renderProfileId ? (
                  <CostIndicator
                    estimate={estimateRunCost(
                      { budgetMode: true, durationSeconds: run.brief.durationSeconds ?? 30 },
                      profileToProductionCostConfig(getRenderProfile(renderProfileId), costConfig)
                    )}
                    actualCostNis={run.actualTotalNis ?? costLedger?.summary.totalNis ?? null}
                    renderProfileId={renderProfileId}
                  />
                ) : null}
                <CostLedger ledger={costLedger} renderProfileId={renderProfileId} />
                <div className="stage-grid">
                  {STAGE_ORDER.map((stage) => {
                    const s = run.stages.find((x) => x.stage === stage);
                    return (
                      <AdminStageCard
                        key={stage}
                        stage={stage}
                        run={run}
                        status={s?.status ?? "PENDING"}
                        error={s?.error ?? null}
                        output={s?.output ?? null}
                        artifacts={artifacts.filter((a) => a.stage === stage)}
                        onAction={() => void refreshRun(run.id)}
                      />
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </main>
      )}
    </div>
  );
}

function AdminStageCard({
  stage,
  run,
  status,
  error,
  output,
  artifacts,
  onAction
}: {
  stage: StageName;
  run: ProjectRunView;
  status: string;
  error: string | null;
  output: unknown;
  artifacts: ArtifactRow[];
  onAction: () => void;
}) {
  const [busy, setBusy] = useState(false);
  async function approve() {
    setBusy(true);
    try {
      await apiPost(`/runs/${run.id}/stages/${stage}/approve`);
      onAction();
    } finally {
      setBusy(false);
    }
  }
  async function rerun() {
    setBusy(true);
    try {
      await apiPost(`/runs/${run.id}/stages/${stage}/rerun`);
      onAction();
    } finally {
      setBusy(false);
    }
  }
  async function openArtifact(id: string) {
    const { url } = await apiGet<{ url: string }>(`/artifacts/${id}/signed-url`);
    window.open(url, "_blank");
  }
  return (
    <article className={`stage-card stage-${status.toLowerCase()}`}>
      <header>
        <strong>{STAGE_LABELS[stage]}</strong>
        <span className="stage-code">{stage}</span>
        <span className={`badge badge-${status.toLowerCase()}`}>{statusLabelHe(status)}</span>
      </header>
      {error ? (
        <div className={isQuotaErrorMessage(error) ? "error error-quota" : "error"}>
          <StageErrorView error={error} />
        </div>
      ) : null}
      {output ? (
        <>
          <StageOutputView stage={stage} output={output} artifacts={artifacts} onOpenArtifact={openArtifact} />
          {stage === "brief" ? <BriefQuickEditor runId={run.id} output={output} onSaved={onAction} /> : null}
          <StageUploadControls runId={run.id} stage={stage} output={output} onSaved={onAction} />
          <StageEditor runId={run.id} stage={stage} output={output} onSaved={onAction} />
        </>
      ) : null}
      <div className="stage-actions">
        {status === "AWAITING_APPROVAL" ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void approve()}>
            אשר
          </button>
        ) : null}
        <button type="button" disabled={busy} onClick={() => void rerun()}>
          הרץ מחדש
        </button>
      </div>
    </article>
  );
}
