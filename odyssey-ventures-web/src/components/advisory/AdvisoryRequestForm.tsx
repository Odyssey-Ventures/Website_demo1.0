"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Field, fieldClass, Honeypot } from "@/components/forms/FormParts";
import { Button } from "@/components/ui/Button";
import { siteConfig } from "@/config/site";
import { advisorAreas, type AdvisorArea } from "@/data/advisor-profiles";
import type { Dictionary } from "@/i18n/dictionaries";
import { cn } from "@/lib/utils";

/** Payment option for one tier, read on the server from Vercel variables (src/config/payments.ts). */
export interface AdvisoryPayment {
  tier: "guest" | "member";
  url?: string;
  price?: string;
}

interface AdvisoryRequestFormProps {
  lang: string;
  dict: Dictionary["advisoryRequest"];
  areas: Dictionary["advisors"]["areas"];
  payments: AdvisoryPayment[];
  /** Set on an advisor's page: the form asks for a meeting with that advisor. */
  advisor?: { name: string; area: AdvisorArea };
}

const stageKeys = ["idea", "seed", "seriesA", "growth", "corporate", "other"] as const;
const timezones = ["PT", "KST"] as const;
type Tier = "guest" | "member" | "pro";
type Status = "idle" | "sending" | "redirecting" | "saved" | "notReady" | "error";

const MIN_SLOTS = 3;
const MAX_SLOTS = 5;
const WEEKS_AHEAD = 6;

/** Mondays of the coming weeks (local time), starting next week, as YYYY-MM-DD. */
function upcomingMondays(count: number): string[] {
  const today = new Date();
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7));
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(monday);
    day.setDate(monday.getDate() + index * 7);
    return isoDate(day);
  });
}

function isoDate(day: Date): string {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

function weekDays(monday: string): string[] {
  const [year, month, date] = monday.split("-").map(Number);
  return Array.from({ length: 7 }, (_, index) => isoDate(new Date(year, month - 1, date + index)));
}

/**
 * 1:1 Advisory request, paid up front. The person picks a week and at least three times that week,
 * then pays (Stripe Payment Link per tier). The answers go to the "AdvisoryRequests" sheet and are emailed
 * only to the addresses set in the Apps Script (docs/apps-script/Code.gs). Pro members skip payment.
 */
export function AdvisoryRequestForm({ lang, dict, areas, payments, advisor }: AdvisoryRequestFormProps) {
  const locale = lang === "ko" ? "ko-KR" : "en-US";
  const weeks = useMemo(() => upcomingMondays(WEEKS_AHEAD), []);
  const [week, setWeek] = useState("");
  const [slots, setSlots] = useState<Array<{ day: string; time: string }>>(
    Array.from({ length: MIN_SLOTS }, () => ({ day: "", time: "" }))
  );
  const [tier, setTier] = useState<Tier>("guest");
  const [status, setStatus] = useState<Status>("idle");
  const [slotError, setSlotError] = useState(false);
  const [paid, setPaid] = useState(false);

  useEffect(() => {
    setWeek(weeks[0] ?? "");
    setPaid(new URLSearchParams(window.location.search).get("checkout") === "success");
  }, [weeks]);

  const days = week ? weekDays(week) : [];
  const dayLabel = (day: string) => {
    const [year, month, date] = day.split("-").map(Number);
    return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", weekday: "short" }).format(new Date(year, month - 1, date));
  };
  const weekLabel = (monday: string) => {
    const all = weekDays(monday);
    return `${dayLabel(all[0])} – ${dayLabel(all[6])}`;
  };
  const payment = tier === "pro" ? undefined : payments.find((option) => option.tier === tier);
  const tierPrice = (key: Tier) => (key === "pro" ? dict.tiers.pro.price : payments.find((option) => option.tier === key)?.price);

  function changeWeek(next: string) {
    setWeek(next);
    setSlots((current) => current.map(() => ({ day: "", time: "" })));
  }

  function updateSlot(index: number, part: "day" | "time", value: string) {
    setSlotError(false);
    setSlots((current) => current.map((slot, i) => (i === index ? { ...slot, [part]: value } : slot)));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (String(data.get("website") ?? "")) return;

    const chosen = slots.filter((slot) => slot.day && slot.time);
    const distinct = new Set(chosen.map((slot) => `${slot.day} ${slot.time}`));
    if (distinct.size < MIN_SLOTS) {
      setSlotError(true);
      return;
    }

    const timezone = String(data.get("timezone") ?? "PT");
    const requestId = crypto.randomUUID();
    const fields: Record<string, string> = {
      requestId,
      company: String(data.get("company") ?? "").trim(),
      name: String(data.get("name") ?? "").trim(),
      email: String(data.get("email") ?? "").trim(),
      stage: String(data.get("stage") ?? ""),
      field: String(data.get("field") ?? ""),
      preferredExpert: String(data.get("preferredExpert") ?? "").trim(),
      request: String(data.get("request") ?? "").trim(),
      week,
      slots: [...distinct].map((slot) => `${slot} ${timezone}`).join(" / "),
      timezone,
      tier,
      paymentStatus: tier === "pro" ? "pro-member" : "pending",
    };

    setStatus("sending");
    const response = await fetch("/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "advisory", lang, page: window.location.pathname, fields }),
    }).catch(() => null);

    if (!response || (!response.ok && response.status !== 503)) {
      setStatus("error");
      return;
    }
    if (response.status === 503) {
      // Not connected to the operations sheet yet: hand the request to the visitor's email app instead.
      const body = Object.entries(fields)
        .map(([key, value]) => `${key}: ${value || "-"}`)
        .join("\n");
      window.location.href = `mailto:${siteConfig.advisoryEmails.join(",")}?subject=${encodeURIComponent(`${dict.subjectPrefix}: ${fields.name}`)}&body=${encodeURIComponent(body)}`;
    }

    if (tier === "pro") {
      setStatus("saved");
      return;
    }
    if (!payment?.url) {
      setStatus("notReady");
      return;
    }
    const link = new URL(payment.url);
    if (link.hostname.endsWith("stripe.com")) {
      link.searchParams.set("client_reference_id", requestId);
      link.searchParams.set("prefilled_email", fields.email);
    }
    setStatus("redirecting");
    window.location.href = link.toString();
  }

  if (paid) {
    return (
      <p role="status" className="rounded-lg border border-line bg-brand-green/20 p-6 font-medium text-navy">
        {dict.paidNotice}
      </p>
    );
  }

  const busy = status === "sending" || status === "redirecting";
  const done = status === "saved" || status === "notReady";
  const isTest = payment?.url?.includes("stripe.com/test_");

  return (
    <form onSubmit={handleSubmit} className="relative rounded-lg border border-line bg-white p-6 shadow-card sm:p-8">
      <Honeypot />
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label={dict.company}>
          <input name="company" type="text" required autoComplete="organization" className={fieldClass} />
        </Field>
        <Field label={dict.stage}>
          <select name="stage" defaultValue="seed" className={fieldClass}>
            {stageKeys.map((key) => (
              <option key={key} value={key}>
                {dict.stages[key]}
              </option>
            ))}
          </select>
        </Field>
        <Field label={dict.name}>
          <input name="name" type="text" required autoComplete="name" className={fieldClass} />
        </Field>
        <Field label={dict.email}>
          <input name="email" type="email" required autoComplete="email" className={fieldClass} />
        </Field>
        <Field label={dict.field}>
          <select name="field" required defaultValue={advisor?.area ?? "unsure"} className={fieldClass}>
            <option value="unsure">{dict.unsure}</option>
            {advisorAreas.map((key) => (
              <option key={key} value={key}>
                {areas[key]}
              </option>
            ))}
          </select>
        </Field>
        <Field label={dict.preferredExpert}>
          <input name="preferredExpert" type="text" defaultValue={advisor?.name} className={fieldClass} />
        </Field>
      </div>

      <Field label={dict.request} className="mt-5">
        <textarea name="request" required rows={5} placeholder={dict.requestHint} className={fieldClass} />
      </Field>

      <fieldset className="mt-8 border-t border-line pt-6">
        <legend className="text-lg font-semibold text-navy">{dict.scheduleTitle}</legend>
        <p className="mt-1 text-sm leading-relaxed text-muted">{dict.scheduleHint}</p>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <Field label={dict.week}>
            <select required value={week} onChange={(event) => changeWeek(event.target.value)} className={fieldClass}>
              {weeks.map((monday) => (
                <option key={monday} value={monday}>
                  {weekLabel(monday)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={dict.timezone}>
            <select name="timezone" defaultValue={lang === "ko" ? "KST" : "PT"} className={fieldClass}>
              {timezones.map((zone) => (
                <option key={zone} value={zone}>
                  {dict.timezones[zone]}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <ol className="mt-5 space-y-3">
          {slots.map((slot, index) => (
            <li key={index} className="grid grid-cols-[auto,1fr,1fr] items-end gap-3">
              <span className="pb-3 text-sm font-semibold text-muted">{index + 1}</span>
              <label className="block text-sm font-medium text-navy">
                <span className="sr-only">
                  {dict.slotDay} {index + 1}
                </span>
                <select
                  value={slot.day}
                  required={index < MIN_SLOTS}
                  onChange={(event) => updateSlot(index, "day", event.target.value)}
                  className={fieldClass}
                >
                  <option value="">{dict.slotDay}</option>
                  {days.map((day) => (
                    <option key={day} value={day}>
                      {dayLabel(day)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-medium text-navy">
                <span className="sr-only">
                  {dict.slotTime} {index + 1}
                </span>
                <input
                  type="time"
                  step={1800}
                  value={slot.time}
                  required={index < MIN_SLOTS}
                  onChange={(event) => updateSlot(index, "time", event.target.value)}
                  className={fieldClass}
                />
              </label>
            </li>
          ))}
        </ol>
        {slots.length < MAX_SLOTS ? (
          <button
            type="button"
            onClick={() => setSlots((current) => [...current, { day: "", time: "" }])}
            className="mt-3 text-sm font-medium text-brand-blue hover:text-brand-blue-dark"
          >
            + {dict.addSlot}
          </button>
        ) : null}
        {slotError ? (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {dict.slotError}
          </p>
        ) : null}
      </fieldset>

      <fieldset className="mt-8 border-t border-line pt-6">
        <legend className="text-lg font-semibold text-navy">{dict.tierTitle}</legend>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {(["guest", "member", "pro"] as const).map((key) => (
            <label
              key={key}
              className={cn(
                "flex cursor-pointer flex-col rounded-md border p-4 transition-colors",
                tier === key ? "border-brand-blue bg-brand-blue-tint/40" : "border-line hover:border-navy/40"
              )}
            >
              <span className="flex items-center gap-2">
                <input type="radio" name="tier" value={key} checked={tier === key} onChange={() => setTier(key)} />
                <span className="font-semibold text-navy">{dict.tiers[key].name}</span>
              </span>
              <span className="mt-2 text-lg font-semibold text-navy">{tierPrice(key) ?? dict.priceTbd}</span>
              <span className="mt-1 text-xs leading-relaxed text-muted">{dict.tiers[key].note}</span>
            </label>
          ))}
        </div>
        <p className="mt-3 text-sm leading-relaxed text-muted">{dict.prepayNote}</p>
      </fieldset>

      {done ? (
        <p role="status" className="mt-6 rounded-md bg-brand-green/20 px-4 py-3 text-sm font-medium text-navy">
          {status === "saved" ? dict.status.proSaved : dict.status.notReady}
        </p>
      ) : (
        <>
          <Button type="submit" disabled={busy} className="mt-6 w-full sm:w-auto">
            {busy ? dict.status.sending : tier === "pro" ? dict.status.submit : dict.status.payAndSubmit}
          </Button>
          <p role="status" aria-live="polite" className={cn("mt-3 text-sm", status === "error" ? "text-red-700" : "text-muted")}>
            {status === "error"
              ? `${dict.status.error} ${siteConfig.email}`
              : status === "redirecting"
                ? dict.status.redirecting
                : tier === "pro"
                  ? ""
                  : dict.status.payNote}
          </p>
          {isTest ? <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">{dict.testNotice}</p> : null}
        </>
      )}
    </form>
  );
}
