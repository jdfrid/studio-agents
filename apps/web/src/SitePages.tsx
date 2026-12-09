import { useEffect, useState, type FormEvent } from "react";
import { formatNumber } from "./i18n/format.js";
import { useTranslation } from "react-i18next";
import { trackEvent } from "./analytics.js";
import { apiPost } from "./api.js";
import { useAuth } from "./AuthContext.js";
import { CheckoutDialog } from "./CheckoutDialog.js";
import { PricingCards } from "./PricingCards.js";
import { PublicChrome } from "./PublicChrome.js";
import {
  CHECKOUT_PLANS,
  PRODUCT_EMAIL,
  checkoutCurrencyFromLocale,
  checkoutLocaleFromLanguage,
  type CheckoutPlanId
} from "@studio/shared";
import { enabledCheckoutPlansForUser } from "./checkoutPlans.js";

function checkoutItemParams(plan: CheckoutPlanId) {
  const item = CHECKOUT_PLANS[plan];
  return { currency: "USD", value: item.priceUsd, plan, item_name: plan, item_interval: item.interval };
}

export function AboutPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t } = useTranslation("site");
  return (
    <PublicChrome onNavigate={onNavigate}>
      <main className="site-page">
        <p className="eyebrow">{t("about.eyebrow")}</p>
        <h1>{t("about.title")}</h1>
        <p className="site-lead">{t("about.lead")}</p>
        <section className="site-prose">
          <h2>{t("about.whatTitle")}</h2>
          <p>{t("about.whatBody")}</p>
          <h2>{t("about.whoTitle")}</h2>
          <p>{t("about.whoBody")}</p>
          <h2>{t("about.howTitle")}</h2>
          <p>{t("about.howBody")}</p>
        </section>
      </main>
    </PublicChrome>
  );
}

export function ContactPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, i18n } = useTranslation("site");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "ok" | "error">("idle");
  const [error, setError] = useState("");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setStatus("sending");
    setError("");
    try {
      await apiPost("/contact", {
        name,
        email,
        subject,
        message,
        locale: i18n.language?.startsWith("he") ? "he" : "en",
        companyWebsite: honeypot
      });
      setStatus("ok");
      setName("");
      setEmail("");
      setSubject("");
      setMessage("");
    } catch (err) {
      setStatus("error");
      setError((err as Error).message || t("contact.error"));
    }
  }

  return (
    <PublicChrome onNavigate={onNavigate}>
      <main className="site-page">
        <p className="eyebrow">{t("contact.eyebrow")}</p>
        <h1>{t("contact.title")}</h1>
        <p className="site-lead">{t("contact.lead")}</p>
        <p className="muted">
          <a href={`mailto:${PRODUCT_EMAIL}`}>{t("contact.writeTo", { email: PRODUCT_EMAIL })}</a>
        </p>
        {status === "ok" ? (
          <p className="site-success">{t("contact.thanks")}</p>
        ) : (
          <form className="contact-form" onSubmit={(e) => void onSubmit(e)}>
            <label>
              {t("contact.name")}
              <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
            </label>
            <label>
              {t("contact.email")}
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label>
              {t("contact.subject")}
              <input value={subject} onChange={(e) => setSubject(e.target.value)} required minLength={3} maxLength={160} />
            </label>
            <label>
              {t("contact.message")}
              <textarea value={message} onChange={(e) => setMessage(e.target.value)} required minLength={10} rows={6} />
            </label>
            <label className="contact-honeypot" aria-hidden>
              Company website
              <input tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
            </label>
            {error ? <p className="error-inline">{error}</p> : null}
            <button type="submit" className="primary" disabled={status === "sending"}>
              {status === "sending" ? t("contact.sending") : t("contact.send")}
            </button>
          </form>
        )}
      </main>
    </PublicChrome>
  );
}

export function LegalPage({
  kind,
  onNavigate
}: {
  kind: "terms" | "privacy" | "commercial";
  onNavigate: (path: string) => void;
}) {
  const { t } = useTranslation("site");
  const sections = t(`legal.${kind}.sections`, { returnObjects: true }) as { title: string; body: string }[];
  return (
    <PublicChrome onNavigate={onNavigate}>
      <main className="site-page">
        <p className="eyebrow">{t(`legal.${kind}.eyebrow`)}</p>
        <h1>{t(`legal.${kind}.title`)}</h1>
        <p className="site-lead">{t(`legal.${kind}.updated`)}</p>
        <article className="site-prose">
          {Array.isArray(sections)
            ? sections.map((section) => (
                <section key={section.title}>
                  <h2>{section.title}</h2>
                  <p>{section.body}</p>
                </section>
              ))
            : null}
        </article>
      </main>
    </PublicChrome>
  );
}

const PENDING_PLAN_KEY = "reelmino:pending-plan";

export function PricingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, i18n } = useTranslation();
  const { t: st } = useTranslation("site");
  const { login, user } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [purchaseError, setPurchaseError] = useState("");
  const [checkout, setCheckout] = useState<{ url: string; plan: CheckoutPlanId } | null>(null);
  const currency = checkoutCurrencyFromLocale(i18n.resolvedLanguage);
  const billingReady = enabledCheckoutPlansForUser(user, currency).length > 0;

  useEffect(() => {
    if (!user) return;
    const pending = sessionStorage.getItem(PENDING_PLAN_KEY) as CheckoutPlanId | null;
    if (!pending) return;
    sessionStorage.removeItem(PENDING_PLAN_KEY);
    if (pending === "payg" || pending === "starter" || pending === "business") void buy(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  async function buy(plan: CheckoutPlanId) {
    if (!user) {
      sessionStorage.setItem(PENDING_PLAN_KEY, plan);
      login();
      return;
    }
    setBusy(plan);
    setPurchaseError("");
    try {
      const { checkoutUrl } = await apiPost<{ checkoutUrl: string }>("/billing/checkout", {
        plan,
        locale: checkoutLocaleFromLanguage(i18n.resolvedLanguage)
      });
      setCheckout({ url: checkoutUrl, plan });
      trackEvent("begin_checkout", checkoutItemParams(plan));
    } catch (err) {
      setPurchaseError((err as Error).message || t("dashboard.purchaseError"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <PublicChrome onNavigate={onNavigate}>
      <main className="site-page">
        <p className="eyebrow">{t("landing.plans.eyebrow")}</p>
        <h1>{t("landing.plans.title")}</h1>
        <p className="site-lead">{st("pricing.checkoutLead")}</p>
        {user ? (
          <p className="pricing-balance">
            {st("pricing.yourBalance", { count: formatNumber(user.credits ?? 0) })}
          </p>
        ) : null}
        <div className="site-pricing-cards">
          <PricingCards
            mode="checkout"
            busy={busy}
            user={user}
            billingReady={billingReady}
            signedIn={Boolean(user)}
            onSelect={(plan) => void buy(plan)}
            onContact={() => onNavigate("/contact")}
          />
        </div>
        {user && !billingReady ? <p className="muted billing-note">{t("dashboard.billingUnavailable")}</p> : null}
        {purchaseError ? <p className="error-inline">{purchaseError}</p> : null}
        <div className="site-cta-row">
          <button type="button" className="button-secondary" onClick={() => onNavigate("/contact")}>
            {st("pricing.contactCta")}
          </button>
        </div>
      </main>
      <CheckoutDialog
        checkoutUrl={checkout?.url ?? null}
        planName={checkout ? t(`landing.plans.${checkout.plan}.name`) : ""}
        onClose={() => setCheckout(null)}
        onComplete={() => {
          if (checkout) {
            trackEvent("purchase", {
              ...checkoutItemParams(checkout.plan),
              transaction_id: `${user?.id ?? "anon"}-${checkout.plan}-${Date.now()}`
            });
          }
        }}
      />
    </PublicChrome>
  );
}
