import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { trackEvent } from "./analytics.js";
import { useAuth } from "./AuthContext.js";
import { PricingCards } from "./PricingCards.js";
import { PublicChrome } from "./PublicChrome.js";
import { peekPendingBrief, savePendingBrief } from "./pendingBrief.js";

const EXAMPLES = [
  { id: "cafe", art: "/art/biz-cafe.webp" },
  { id: "salon", art: "/art/biz-salon.webp" },
  { id: "gym", art: "/art/biz-gym.webp" },
  { id: "bakery", art: "/art/biz-bakery.webp" }
] as const;

const SAMPLES = [
  { id: "restaurant", video: "/samples/restaurant.mp4", poster: "/samples/restaurant.webp" },
  { id: "salon", video: "/samples/salon.mp4", poster: "/samples/salon.webp" },
  { id: "gym", video: "/samples/gym.mp4", poster: "/samples/gym.webp" },
  { id: "realestate", video: "/samples/realestate.mp4", poster: "/samples/realestate.webp" },
  { id: "shop", video: "/samples/shop.mp4", poster: "/samples/shop.webp" }
] as const;

function initialIdea(): string {
  try {
    const fromQuery = new URLSearchParams(window.location.search).get("idea");
    if (fromQuery) return fromQuery.slice(0, 1000);
  } catch {
    // ignore
  }
  return peekPendingBrief() ?? "";
}

export function LandingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, i18n } = useTranslation();
  const { login } = useAuth();
  const arrow = i18n.dir() === "rtl" ? "←" : "→";
  const [idea, setIdea] = useState(initialIdea);
  const [ideaError, setIdeaError] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const heroVideoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    // Some mobile browsers ignore the autoplay attribute until play() is called on a muted video.
    const video = heroVideoRef.current;
    if (video) {
      video.muted = true;
      void video.play().catch(() => undefined);
    }
  }, []);

  function startWithIdea(location: string) {
    const text = idea.trim();
    if (text.length < 3) {
      setIdeaError(true);
      inputRef.current?.focus();
      trackEvent("cta_click", { location: `${location}_empty` });
      return;
    }
    savePendingBrief(text);
    trackEvent("cta_click", { location, idea_length: text.length });
    trackEvent("try_box_submit", { location, idea_length: text.length });
    login();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    startWithIdea("hero_try_box");
  }

  function freeCta(location: string) {
    if (idea.trim().length >= 3) {
      startWithIdea(location);
      return;
    }
    trackEvent("cta_click", { location });
    login();
  }

  return (
    <PublicChrome onNavigate={onNavigate}>
      <main className="landing-main landing-v2">
        <section className="v2-hero">
          <img className="v2-hero-bg" src="/art/hero-bg.webp" alt="" aria-hidden width={1376} height={768} />
          <div className="v2-hero-copy">
            <p className="v2-free-pill">{t("landing.v2.freePill")}</p>
            <h1>
              {t("landing.v2.title")} <em>{t("landing.v2.titleAccent")}</em>
            </h1>
            <p className="landing-tagline">{t("landing.v2.subtitle")}</p>

            <form className="v2-try" onSubmit={onSubmit}>
              <label htmlFor="v2-idea">{t("landing.v2.tryLabel")}</label>
              <textarea
                id="v2-idea"
                ref={inputRef}
                rows={2}
                maxLength={1000}
                value={idea}
                placeholder={t("landing.v2.tryPlaceholder")}
                onChange={(event) => {
                  setIdea(event.target.value);
                  if (ideaError) setIdeaError(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    startWithIdea("hero_try_box");
                  }
                }}
              />
              {ideaError ? <p className="v2-try-error">{t("landing.v2.tryEmpty")}</p> : null}
              <div className="v2-examples" aria-label={t("landing.v2.examplesLabel")}>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    className="v2-example"
                    onClick={() => {
                      setIdea(t(`landing.v2.examples.${ex.id}.idea`));
                      setIdeaError(false);
                      trackEvent("try_example_click", { example: ex.id });
                      inputRef.current?.focus();
                    }}
                  >
                    <img src={ex.art} alt="" width={36} height={45} loading="lazy" />
                    {t(`landing.v2.examples.${ex.id}.label`)}
                  </button>
                ))}
              </div>
              <button type="submit" className="primary landing-cta v2-cta">
                {t("landing.v2.cta")}
                <span aria-hidden>{arrow}</span>
              </button>
              <p className="muted v2-try-hint">
                {t("landing.v2.tryHint")}{" "}
                <button type="button" className="link-inline" onClick={() => freeCta("hero_signup_link")}>
                  {t("landing.v2.signupFirst")}
                </button>
              </p>
            </form>
          </div>

          <div className="v2-hero-video">
            <div className="v2-phone">
              <video
                ref={heroVideoRef}
                src="/samples/hero.mp4"
                poster="/samples/hero-poster.webp"
                autoPlay
                muted
                loop
                playsInline
                preload="auto"
                aria-label={t("landing.v2.heroVideoLabel")}
              />
            </div>
            <div className="v2-hero-note">
              <strong>{t("landing.v2.heroNoteTitle")}</strong>
              <span>{t("landing.v2.heroNoteBody")}</span>
            </div>
          </div>
        </section>

        <div className="logos-line" aria-hidden>
          <span>Instagram Reels</span>
          <span>TikTok</span>
          <span>YouTube Shorts</span>
          <span>{t("landing.platforms.web")}</span>
        </div>

        <section className="v2-samples" id="examples" aria-label={t("landing.v2.samplesTitle")}>
          <div className="section-heading">
            <p className="eyebrow">{t("landing.v2.samplesEyebrow")}</p>
            <h2>{t("landing.v2.samplesTitle")}</h2>
            <p className="section-lead">{t("landing.v2.samplesLead")}</p>
          </div>
          <div className="v2-sample-grid">
            {SAMPLES.map((sample) => (
              <figure key={sample.id}>
                <video
                  src={sample.video}
                  poster={sample.poster}
                  controls
                  playsInline
                  preload="none"
                  onPlay={() => trackEvent("sample_video_play", { sample: sample.id })}
                />
                <figcaption>{t(`landing.v2.samples.${sample.id}`)}</figcaption>
              </figure>
            ))}
          </div>
        </section>

        <section className="landing-process v2-process" id="how-it-works">
          <div className="section-heading">
            <p className="eyebrow">{t("landing.process.eyebrow")}</p>
            <h2>{t("landing.v2.processTitle")}</h2>
          </div>
          <ol>
            {(["describe", "review", "publish"] as const).map((step, index) => (
              <li key={step}>
                <img src={`/art/step-${step}.webp`} alt="" width={160} height={160} loading="lazy" />
                <span>0{index + 1}</span>
                <div>
                  <h3>{t(`landing.v2.steps.${step}Title`)}</h3>
                  <p>{t(`landing.v2.steps.${step}Body`)}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="landing-audience" aria-label={t("landing.audience.label")}>
          <div className="section-heading">
            <p className="eyebrow">{t("landing.audience.eyebrow")}</p>
            <h2>{t("landing.audience.title")}</h2>
          </div>
          <div className="landing-audience-grid">
            <article>
              <img src="/art/icon-local.webp" alt="" width={72} height={72} loading="lazy" />
              <h3>{t("landing.audience.localTitle")}</h3>
              <p>{t("landing.audience.localBody")}</p>
            </article>
            <article>
              <img src="/art/icon-marketer.webp" alt="" width={72} height={72} loading="lazy" />
              <h3>{t("landing.audience.marketerTitle")}</h3>
              <p>{t("landing.audience.marketerBody")}</p>
            </article>
            <article>
              <img src="/art/icon-phone.webp" alt="" width={72} height={72} loading="lazy" />
              <h3>{t("landing.audience.phoneTitle")}</h3>
              <p>{t("landing.audience.phoneBody")}</p>
            </article>
          </div>
        </section>

        <section className="landing-pricing" id="pricing">
          <div className="section-heading">
            <p className="eyebrow">{t("landing.plans.eyebrow")}</p>
            <h2>{t("landing.v2.pricingTitle")}</h2>
            <p className="section-lead">{t("landing.plans.lead")}</p>
          </div>
          <PricingCards mode="teaser" onSelect={() => onNavigate("/pricing")} />
        </section>

        <section className="brand-banner v2-banner">
          <img className="v2-banner-art" src="/art/banner-art.webp" alt="" aria-hidden loading="lazy" />
          <h2>{t("landing.v2.closeTitle")}</h2>
          <button
            type="button"
            className="primary lime"
            onClick={() => {
              if (idea.trim().length >= 3) {
                startWithIdea("footer_banner");
                return;
              }
              trackEvent("cta_click", { location: "footer_banner" });
              window.scrollTo({ top: 0, behavior: "smooth" });
              window.setTimeout(() => inputRef.current?.focus(), 400);
            }}
          >
            {t("landing.v2.cta")}
            <span aria-hidden>{arrow}</span>
          </button>
        </section>
      </main>
    </PublicChrome>
  );
}
