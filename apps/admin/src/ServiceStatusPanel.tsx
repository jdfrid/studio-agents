import { useCallback, useEffect, useState } from "react";
import { apiGet } from "./api.js";

type Status = "ok" | "low" | "blocked" | "check_failed" | "no_balance" | "not_configured";

type QuoteLine = {
  provider: string;
  activity: string;
  operations: number;
  operationUnit: string;
  usd: number;
};

type VendorRow = {
  provider: string;
  name: string;
  status: Status;
  balance: number | null;
  balanceUnit: string | null;
  noBalanceApi: boolean;
  operationsLeft: number | null;
  operationsUnit: string | null;
  videosLeft: number | null;
  pipelineUsd: number | null;
  vendorVideoUsd: number | null;
  monthSpendUsd: number | null;
  ledgerTracked: boolean;
  knownLimit: string | null;
  lastCheckedAt: string | null;
  billingUrl: string | null;
  requiredForVideo: boolean;
  note: string | null;
  checkError: string | null;
};

type ServiceStatus = {
  generatedAt: string;
  readFrom: "worker_poll" | "live";
  rateLimited: boolean;
  liveError: string | null;
  quote: {
    videoSeconds: number;
    billedVideoSeconds: number;
    profileLabelHe: string;
    totalUsd: number;
    lines: QuoteLine[];
  };
  summary: {
    videosRemaining: number | null;
    bottleneckName: string | null;
    headline: string;
    caveat: string | null;
  };
  vendors: VendorRow[];
};

const STATUS_LABEL: Record<Status, { label: string; tone: string }> = {
  ok: { label: "תקין", tone: "ok" },
  low: { label: "נמוך", tone: "warn" },
  blocked: { label: "חסום", tone: "bad" },
  check_failed: { label: "הבדיקה נכשלה", tone: "bad" },
  no_balance: { label: "אין API ליתרה", tone: "warn" },
  not_configured: { label: "לא מוגדר", tone: "off" }
};

const ACTIVITY: Record<string, string> = {
  video: "שניות וידאו",
  image: "תמונות",
  script: "קריאות טקסט",
  tts: "קריאות קריינות",
  music: "קטע מוזיקה"
};

const OP_UNIT: Record<string, string> = {
  video_seconds: "שניות וידאו",
  narrations: "קריינות",
  credits: "קרדיטים",
  images: "תמונות",
  text_calls: "קריאות טקסט",
  tts_calls: "קריאות קריינות",
  music_clips: "קטעי מוזיקה"
};

export function ServiceStatusPanel() {
  const [data, setData] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async (live = false) => {
    if (live) setChecking(true);
    try {
      setData(await apiGet<ServiceStatus>(live ? "/admin/service-status?live=1" : "/admin/service-status"));
      setError("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [load]);

  if (!data)
    return error ? <p className="error-inline">{error}</p> : <p className="muted">טוען מצב ספקים…</p>;

  const summaryTone =
    data.summary.videosRemaining === 0
      ? "bad"
      : data.summary.videosRemaining === null
        ? "warn"
        : data.summary.videosRemaining <= 3
          ? "warn"
          : "ok";
  const title =
    data.summary.videosRemaining === null
      ? "אי אפשר לחשב כמה סרטונים נשארו"
      : `אפשר להפיק עוד כ־${data.summary.videosRemaining.toLocaleString("he-IL")} סרטונים. צוואר הבקבוק: ${data.summary.bottleneckName ?? "—"}.`;

  return (
    <section className="services-panel">
      <header className="services-head">
        <div>
          <h2>מצב ספקים</h2>
          <p className="muted">
            {data.readFrom === "live" ? "נבדק עכשיו מול הספקים" : "נקרא מבדיקת הרקע (כל כ־5 דקות)"}
            {data.rateLimited ? " · בדיקה חיה דולגה כדי לא להציף את הספקים" : ""}
            {" · "}
            {timeAgo(data.generatedAt, now)}
          </p>
        </div>
        <button type="button" className="primary" disabled={checking} onClick={() => void load(true)}>
          {checking ? "בודק מול הספקים…" : "רענון"}
        </button>
      </header>
      {error ? <p className="error-inline">{error}</p> : null}
      {data.liveError ? (
        <p className="error-inline">הבדיקה החיה נכשלה. מוצגת הקריאה האחרונה שנשמרה.</p>
      ) : null}

      <section className={`capacity-banner tone-${summaryTone}`} role="status">
        <h3>{title}</h3>
        <p>
          המודל הפעיל: {data.quote.profileLabelHe}. סרטון של {data.quote.videoSeconds} שניות עולה כ־
          {usd(data.quote.totalUsd)} ({data.quote.billedVideoSeconds} שניות אצל ספק הווידאו, והשאר תמונות,
          טקסט, קריינות ומוזיקה).
        </p>
        {data.summary.caveat ? (
          <p>אין קריאת יתרה חיה אצל כל ספק שנדרש לסרטון. המספר כאן לא כולל ספקים בלי API ליתרה.</p>
        ) : null}
        <ul className="service-extras">
          {data.quote.lines.map((line) => (
            <li key={`${line.provider}-${line.activity}`}>
              {line.provider}: {line.operations.toLocaleString("he-IL")}{" "}
              {ACTIVITY[line.activity] ?? line.activity} · {usd(line.usd)}
            </li>
          ))}
        </ul>
      </section>

      <div className="table-wrap">
        <table className="services-table">
          <thead>
            <tr>
              <th>ספק</th>
              <th>מצב</th>
              <th>יתרה</th>
              <th>פעולות שנשארו</th>
              <th>סרטוני 30 שנ׳</th>
              <th>הוצאה החודש</th>
              <th>נבדק</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.vendors.map((row) => {
              const status = STATUS_LABEL[row.status];
              const usage = row.operationsLeft === null ? perVideoUse(row, data.quote.lines) : "";
              return (
                <tr key={row.provider} className={row.requiredForVideo ? "row-active" : ""}>
                  <td>
                    <strong>{row.name}</strong>
                    {row.requiredForVideo ? <div className="muted">נדרש לסרטון הפעיל</div> : null}
                    {row.note ? <div className="muted">{row.note}</div> : null}
                    {row.knownLimit ? <div className="muted">{row.knownLimit}</div> : null}
                    {row.checkError ? <div className="error-inline">{row.checkError}</div> : null}
                  </td>
                  <td>
                    <span className={`service-status tone-${status.tone}`}>{status.label}</span>
                  </td>
                  <td>{balanceCell(row)}</td>
                  <td>
                    {operationsCell(row)}
                    {usage ? <div className="muted">{usage}</div> : null}
                  </td>
                  <td>
                    {row.videosLeft === null ? (
                      <span className="muted">—</span>
                    ) : (
                      row.videosLeft.toLocaleString("he-IL")
                    )}
                    {row.pipelineUsd !== null ? (
                      <div className="muted">{usd(row.pipelineUsd)} לסרטון</div>
                    ) : null}
                    {row.pipelineUsd === null && row.vendorVideoUsd !== null ? (
                      <div className="muted">{usd(row.vendorVideoUsd)} ל־30 שנ׳ אצלו</div>
                    ) : null}
                  </td>
                  <td>
                    {row.ledgerTracked ? (
                      usd(row.monthSpendUsd ?? 0)
                    ) : (
                      <span className="muted">לא ביומן העלויות</span>
                    )}
                  </td>
                  <td>{timeAgo(row.lastCheckedAt, now)}</td>
                  <td>
                    {row.billingUrl ? (
                      <a href={row.billingUrl} target="_blank" rel="noreferrer">
                        חיוב
                      </a>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function balanceCell(row: VendorRow): string {
  if (row.noBalanceApi && row.status !== "not_configured" && row.status !== "check_failed")
    return "אין API ליתרה";
  if (row.balance === null) return "—";
  return formatBalance(row.balance, row.balanceUnit);
}

function operationsCell(row: VendorRow): string {
  if (row.operationsLeft === null) return "—";
  const unit = OP_UNIT[row.operationsUnit ?? ""] ?? row.operationsUnit ?? "";
  return `${row.operationsLeft.toLocaleString("he-IL")} ${unit}`.trim();
}

function perVideoUse(row: VendorRow, lines: QuoteLine[]): string {
  const own = lines.filter((line) => line.provider === row.provider);
  if (!own.length) return "";
  return own
    .map(
      (line) =>
        `${line.operations.toLocaleString("he-IL")} ${ACTIVITY[line.activity] ?? line.activity} לסרטון`
    )
    .join(", ");
}

function formatBalance(value: number, unit: string | null): string {
  const name = (unit ?? "").toLowerCase();
  if (name.startsWith("usd")) {
    return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (name.includes("character")) return `${Math.round(value).toLocaleString("he-IL")} תווים`;
  if (name.includes("credit")) return `${value.toLocaleString("he-IL")} קרדיטים`;
  return `${value.toLocaleString("he-IL")} ${unit ?? ""}`.trim();
}

function usd(value: number): string {
  const digits = value > 0 && value < 0.01 ? 3 : 2;
  return `$${value.toFixed(digits)}`;
}

function timeAgo(iso: string | null, now: number): string {
  if (!iso) return "לא נבדק";
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `לפני ${seconds} שנ׳`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `לפני ${minutes} דק׳`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `לפני ${hours} שע׳`;
  return new Date(iso).toLocaleString("he-IL");
}
