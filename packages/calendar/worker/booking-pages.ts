import {
  clientAddress,
  createDb,
  emailSchema,
  overRateLimit,
} from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";

import { BOOKING_PATH } from "../shared/module.ts";
import {
  DAY_MS,
  isTimeZone,
  isoDate,
  parseIsoDate,
  zonedToUtc,
} from "../shared/time.ts";
import { allZones, currentZone, zoneText } from "../shared/zone-names.ts";
import {
  bookingBase,
  bookingHost,
  findType,
  handleFor,
  ownerOf,
} from "./booking-types.ts";
import {
  book,
  bookingOfToken,
  cancelBooking,
  hostNames,
  moveBooking,
  slotsFor,
} from "./booking.ts";
import { escape, linkedHtml } from "./html.ts";
import { events } from "./schema.ts";
import type { BookingTypeRow } from "./schema.ts";
import { CalendarError } from "./store.ts";

/**
 * The public booking pages, served by the Worker as plain HTML: no sign-in,
 * no app to load, and they work without JavaScript (a script only picks the
 * guest's time zone). Guests see free start times, never what the host's
 * calendar holds.
 */

/*
 * Laid out as Cal.com's booker (days to pick on a month, times beside them),
 * in OpenWorkspace's colors: the app's canvas, cobalt and glass-edged cards.
 */
const STYLE = `
:root{color-scheme:light;--page:#eef1f6;--card:#fff;--ink:#161c2b;--ink-2:#5d6577;--ink-3:#6c7484;--line:#e6e8ee;--line-2:#d6dae3;--muted:#f4f6f9;--emph:#e9eefc;--brand:#355cd4;--brand-deep:#2b4bb8;--brand-ink:#fff;--danger:#b5481d;--danger-soft:#fff3eb;--ok:#2c6e45;--ok-soft:#e6f4ea;--shadow:inset 0 0 0 1px rgb(255 255 255/.9),0 0 0 1px rgb(22 28 43/.06),0 12px 30px -18px rgb(22 28 43/.35)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;min-height:100dvh;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",Roboto,sans-serif;background:radial-gradient(1200px 600px at 0 0,#f7efe6 0,transparent 60%),var(--page);background-attachment:fixed;color:var(--ink);-webkit-font-smoothing:antialiased}
main{max-width:620px;margin:0 auto;padding:9vh 16px 48px}
main.wide{max-width:1060px}
a{color:inherit}
h1,h2,p{margin:0}
h1{font-size:20px;line-height:1.3;font-weight:600;letter-spacing:-.02em}
.i{width:16px;height:16px;flex:none}
.card{background:var(--card);border-radius:18px;box-shadow:var(--shadow)}
.booker{display:grid;grid-template-columns:280px minmax(0,1fr);min-height:440px}
.booker.three{grid-template-columns:280px minmax(0,1fr) 260px}
.booker[aria-busy] .calendar,.booker[aria-busy] .times{opacity:.55;transition:opacity .15s .1s}
.info{padding:24px;border-right:1px solid var(--line);display:flex;flex-direction:column;gap:12px;min-width:0}
.host{display:flex;align-items:center;gap:8px;color:var(--ink-2);font-weight:600;text-decoration:none;width:max-content;max-width:100%}
.host:hover{color:var(--ink)}
.avatar{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:linear-gradient(135deg,#f6d6bd,#eab48f);color:#7a3d12;font-size:10px;font-weight:700;flex:none}
.avatar.big{width:64px;height:64px;font-size:22px}
.about{color:var(--ink-2);white-space:pre-line;overflow-wrap:anywhere}
.about a{color:var(--brand)}
.facts{list-style:none;margin:4px 0 0;padding:0;display:grid;gap:10px;color:var(--ink);font-weight:500}
.facts>li{display:flex;gap:8px;align-items:flex-start;min-width:0}
.facts>li>span{min-width:0;overflow-wrap:anywhere}
.facts>li>.i{margin-top:2px;color:var(--ink-2)}
.facts>.when>span{font-weight:600}
.facts .dd{flex:1}
.menu li[hidden]{display:none}
.calendar{padding:24px;min-width:0}
.times{padding:24px 16px 24px 20px;border-left:1px solid var(--line);min-width:0;display:flex;flex-direction:column}
.month{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px}
.month h2{font-size:16px;font-weight:600}
.month h2 span{color:var(--ink-2);font-weight:500}
.steps{display:flex;gap:4px}
.step{display:grid;place-items:center;width:32px;height:32px;border-radius:10px;color:var(--ink);text-decoration:none}
a.step:hover{background:var(--muted)}
span.step{color:var(--ink-3);opacity:.5}
.days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}
.days .wd{font-size:12px;font-weight:500;color:var(--ink-2);text-transform:uppercase;text-align:center;padding:0 0 8px;letter-spacing:.02em}
.day{position:relative;display:grid;place-items:center;aspect-ratio:1;max-height:64px;border-radius:10px;font-size:14px;font-weight:500;color:var(--ink-3);text-decoration:none;font-variant-numeric:tabular-nums;border:1.5px solid transparent}
a.day{background:var(--emph);color:var(--brand-deep);font-weight:650}
a.day:hover{border-color:var(--brand)}
a.day[aria-current]{background:var(--brand);color:var(--brand-ink)}
.day.today::after{content:"";position:absolute;bottom:6px;left:50%;width:4px;height:4px;margin-left:-2px;border-radius:50%;background:currentColor}
.times-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:14px}
.times-head h2{font-size:15px;font-weight:600}
.times-head h2 span{color:var(--ink-2);font-weight:500}
.toggle{display:flex;padding:2px;border-radius:9px;background:var(--muted);box-shadow:inset 0 0 0 1px var(--line)}
.toggle a{padding:2px 8px;border-radius:6px;font-size:12px;font-weight:500;color:var(--ink-2);text-decoration:none}
.toggle a[aria-current]{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 3px rgb(22 28 43/.12)}
.slots{list-style:none;margin:0;padding:0 4px 0 0;display:grid;gap:8px;overflow:auto;max-height:420px;scrollbar-width:thin}
.slot{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:42px;border:1px solid var(--line-2);border-radius:10px;background:var(--card);color:var(--brand-deep);font:inherit;font-weight:600;font-variant-numeric:tabular-nums;text-decoration:none;cursor:pointer}
.slot:hover,.slot:focus-visible{border-color:var(--brand);background:var(--emph);outline:none}
.slot::before{content:"";width:6px;height:6px;border-radius:50%;background:#3fa46a}
.slots form{margin:0}
.empty{color:var(--ink-2)}
.empty a{color:var(--brand);font-weight:600}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 14px;border-radius:10px;border:1px solid transparent;background:none;color:var(--ink);font:inherit;font-weight:600;text-decoration:none;cursor:pointer;white-space:nowrap}
.btn:hover{background:var(--muted)}
.btn-brand{background:var(--brand);color:var(--brand-ink)}
.btn-brand:hover{background:var(--brand-deep)}
.btn-line{border-color:var(--line-2)}
.btn-danger{background:var(--danger);color:#fff}
.btn-danger:hover{background:var(--danger);opacity:.9}
.dd{position:relative;min-width:0}
.dd>summary{list-style:none;display:inline-flex;align-items:center;gap:4px;cursor:pointer;border-radius:6px;padding:1px 4px;margin:-1px -4px;max-width:100%}
.dd>summary::-webkit-details-marker{display:none}
.dd>summary:hover,.dd[open]>summary{background:var(--muted)}
.dd>summary .chev{color:var(--ink-2);transition:transform .15s}
.dd[open]>summary .chev{transform:rotate(180deg)}
.dd>summary span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.menu{position:absolute;z-index:10;top:calc(100% + 6px);left:-30px;width:300px;max-width:calc(100vw - 32px);background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:0 10px 38px -10px rgb(0 0 0/.25),0 10px 20px -15px rgb(0 0 0/.2);padding:6px;font-weight:400}
.menu input{width:100%;height:34px;margin:0 0 6px;padding:0 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink);font:inherit}
.menu input:focus{outline:none;border-color:var(--brand)}
.menu input::-webkit-search-cancel-button{display:none}
.menu ul{list-style:none;margin:0;padding:0;max-height:280px;overflow:auto;scrollbar-width:thin}
.menu a{display:flex;justify-content:space-between;gap:12px;padding:7px 10px;border-radius:6px;text-decoration:none;color:var(--ink)}
.menu a:hover,.menu a:focus-visible{background:var(--muted);outline:none}
.menu a[aria-current]{background:var(--emph);color:var(--brand-deep);font-weight:600}
.menu p{margin:0;padding:7px 10px;color:var(--ink-2)}
.menu p:empty{display:none}
.menu small{color:var(--ink-2);font-variant-numeric:tabular-nums;white-space:nowrap}
.form-side{padding:24px;display:flex;flex-direction:column;min-width:0}
.form{display:grid;gap:16px;align-content:start}
.field{display:grid;gap:6px;font-weight:500;color:var(--ink)}
.field b{font-weight:500}
.field i{font-style:normal;color:var(--ink-3)}
input,textarea{font:inherit;padding:8px 12px;border:1px solid var(--line-2);border-radius:10px;background:var(--card);color:var(--ink);width:100%}
input{height:38px}
input:focus,textarea:focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px var(--emph)}
textarea{min-height:96px;resize:vertical}
@media (pointer:coarse){input,textarea,.menu input{font-size:16px}}
.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.form-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:auto;padding-top:8px}
.fine{color:var(--ink-3);font-size:12px}
.alert{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border-radius:8px;background:var(--danger-soft);color:var(--danger);font-weight:500;margin-bottom:16px}
.alert .i{margin-top:2px}
.note{padding:10px 12px;border-radius:8px;background:var(--muted);color:var(--ink-2);margin-bottom:16px}
.note b{color:var(--ink);font-weight:600}
.done{padding:40px 40px 32px}
.mark{display:grid;place-items:center;width:48px;height:48px;border-radius:50%;margin:0 auto 20px}
.mark .i{width:24px;height:24px}
.mark.ok{background:var(--ok-soft);color:var(--ok)}
.mark.off{background:var(--danger-soft);color:var(--danger)}
.mark.plain{background:var(--muted);color:var(--ink-2)}
.center{text-align:center}
.lead{color:var(--ink-2);margin-top:8px}
.rows{display:grid;grid-template-columns:minmax(90px,1fr) 2fr;gap:20px 16px;margin:28px 0 0;padding:28px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);text-align:left}
.rows:last-child{padding-bottom:0;border-bottom:0}
.rows dt{font-weight:600}
.rows dd{margin:0;color:var(--ink-2);min-width:0;overflow-wrap:anywhere}
.rows dd b{display:block;color:var(--ink);font-weight:500}
.rows a{color:var(--brand)}
.rows s{color:var(--ink-3)}
.pill{display:inline-block;margin-left:6px;padding:0 7px;border-radius:6px;background:var(--emph);color:var(--brand-deep);font-size:12px;font-weight:500}
.change{margin-top:24px;color:var(--ink)}
.change a{color:var(--brand);font-weight:600;text-decoration:none}.change a:hover{text-decoration:underline;text-underline-offset:3px}
.confirm{margin-top:24px;display:grid;gap:12px;justify-items:center}
.confirm div{display:flex;gap:8px}
.confirm form{margin:0}
.profile{display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;margin-bottom:28px}
.types{list-style:none;padding:0;margin:0;overflow:hidden}
.types{border-radius:18px}.types li+li{border-top:1px solid var(--line)}
.types a{display:block;padding:18px 20px;text-decoration:none}
.types a:hover{background:var(--muted)}
.types b{font-weight:600}
.types .about{margin-top:2px}
.types .pill{margin:8px 0 0;width:max-content;display:flex;align-items:center;gap:4px}
.types .pill .i{width:12px;height:12px}
.foot{margin-top:24px;text-align:center;color:var(--ink-3);font-size:12px}
@media (max-width:1000px){.booker.three{grid-template-columns:260px minmax(0,1fr)}.booker.three .times{grid-column:1/-1;border-left:0;border-top:1px solid var(--line);padding:20px 24px}.slots{grid-template-columns:repeat(auto-fill,minmax(110px,1fr));max-height:none;padding:0}}
@media (max-width:700px){body{background:var(--page)}main{padding:16px 12px 40px}.booker,.booker.three{grid-template-columns:minmax(0,1fr)}.info{border-right:0;border-bottom:1px solid var(--line);padding:20px}.calendar,.form-side{padding:20px}.booker.three .times{padding:20px}.done{padding:32px 20px 24px}.rows{grid-template-columns:minmax(0,1fr);gap:4px 0}.rows dd{margin-bottom:12px}.menu{left:-30px}}
`;

/** A second press while the answer is on its way does nothing: it would book, or move, again. Back brings the form back usable. */
const ONCE_SCRIPT = `<script>(function(){var sent=false;addEventListener("submit",function(e){if(sent)e.preventDefault();else sent=true;});addEventListener("pageshow",function(){sent=false;});})();</script>`;

function page(title: string, body: string, status = 200, wide = false) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main${wide ? ' class="wide"' : ""}>${body}</main>${ONCE_SCRIPT}</body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; form-action 'self'; base-uri 'none'",
        "referrer-policy": "no-referrer",
      },
    }
  );
}

/** Lucide's outlines, drawn inline: the pages load nothing else. */
const ICONS = {
  clock: `<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>`,
  pin: `<path d="M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>`,
  video: `<path d="m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.94a.5.5 0 0 0-.78-.42L16 11"/><rect x="2" y="6" width="14" height="12" rx="2"/>`,
  globe: `<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>`,
  calendar: `<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>`,
  left: `<path d="m15 18-6-6 6-6"/>`,
  right: `<path d="m9 18 6-6-6-6"/>`,
  down: `<path d="m6 9 6 6 6-6"/>`,
  check: `<path d="M20 6 9 17l-5-5"/>`,
  x: `<path d="M18 6 6 18M6 6l12 12"/>`,
  alert: `<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>`,
};

const icon = (name: keyof typeof ICONS, className = "i") =>
  `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

const initials = (name: string) =>
  name
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("") || "?";

const alertBox = (message: string) =>
  message
    ? `<p class="alert" role="alert">${icon("alert")}<span>${escape(message)}</span></p>`
    : "";

/** A small centered card: not found, too many tries. */
const notice = (title: string, text: string, status: number) =>
  page(
    title,
    `<div class="card done center"><p class="mark plain">${icon("calendar")}</p><h1>${escape(title)}</h1><p class="lead">${escape(text)}</p></div>`,
    status
  );

const notFound = () =>
  notice(
    "This page isn't here",
    "The link may be old, or the page was turned off.",
    404
  );

const tooMany = () =>
  notice("Too many tries", "Wait a minute and try again.", 429);

const zoneOf = (value: string | undefined | null, fallback: string) =>
  currentZone(value && isTimeZone(value) ? value : fallback);

/** How the guest reads times: `clock=24` for 13:00, else 1:00pm. */
type View = { readonly timeZone: string; readonly h24: boolean };

const viewOf = (url: URL, fallbackZone: string) =>
  ({
    timeZone: zoneOf(url.searchParams.get("tz"), fallbackZone),
    h24: url.searchParams.get("clock") === "24",
  }) satisfies View;

/** The query that keeps a guest's zone and clock on the next page. */
const viewQuery = (view: View) =>
  `tz=${encodeURIComponent(view.timeZone)}${view.h24 ? "&clock=24" : ""}`;

const format =
  (options: Intl.DateTimeFormatOptions) => (ms: number, timeZone: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone, ...options }).format(ms);

/** "9:00am", or "09:00" on a 24-hour clock. */
const timeLabel = (ms: number, view: View) =>
  view.h24
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: view.timeZone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(ms)
    : format({ hour: "numeric", minute: "2-digit" })(ms, view.timeZone)
        .replaceAll(/\s/gu, "")
        .toLowerCase();

const span = (start: number, end: number, view: View) =>
  `${timeLabel(start, view)} – ${timeLabel(end, view)}`;

const dayLabel = format({ weekday: "long", month: "long", day: "numeric" });

const fullDayLabel = format({
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

const zoneName = format({ timeZoneName: "long" });

/** "Europe/Berlin" as "Central European Standard Time", for the instant shown. */
const zoneLabel = (ms: number, timeZone: string) =>
  zoneName(ms, timeZone).split(", ").at(-1) ?? timeZone;

/** The guest's day "YYYY-MM-DD" an instant falls on. */
const localDay = (ms: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(ms);

/**
 * Takes the guest's zone and clock from the browser with one reload, the
 * first time; without JavaScript the host's zone and a 12-hour clock are used.
 */
const viewScript = (url: URL) =>
  url.searchParams.has("tz")
    ? ""
    : `<script>(function(){try{var z=Intl.DateTimeFormat().resolvedOptions().timeZone;var c=new Intl.DateTimeFormat(undefined,{hour:"numeric"}).resolvedOptions().hourCycle;var u=new URL(location.href);if(z)u.searchParams.set("tz",z);if((c==="h23"||c==="h24")&&!u.searchParams.has("clock"))u.searchParams.set("clock","24");location.replace(u.toString());}catch(e){}})();</script>`;

/**
 * The zone picker: a menu of links (it works without JavaScript), searched
 * and labelled with each zone's offset in the browser.
 */
function zonePicker(url: URL, view: View) {
  const zones = allZones.includes(view.timeZone)
    ? allZones
    : [view.timeZone, ...allZones];

  const href = (zone: string) => {
    const next = new URL(url);
    next.searchParams.set("tz", zone);

    return escape(`${next.pathname}${next.search}`);
  };

  const items = zones
    .map(
      (zone) =>
        `<li><a data-swap href="${href(zone)}" data-z="${escape(zone)}"${zone === view.timeZone ? ' aria-current="true"' : ""}><span>${escape(zoneText(zone))}</span><small></small></a></li>`
    )
    .join("");

  return `<details class="dd" id="zones"><summary aria-label="Time zone: ${escape(zoneText(view.timeZone))}"><span>${escape(zoneText(view.timeZone))}</span>${icon("down", "i chev")}</summary><div class="menu"><input type="search" placeholder="Search time zones" aria-label="Search time zones" autocomplete="off"><ul>${items}</ul><p role="status"></p></div></details>`;
}

/**
 * The days page without a reload: a `data-swap` link (a day, a month, the
 * clock, a zone) fetches its page and puts its card in place of this one, and
 * Back goes back the same way. Focus stays on the control used, or goes to a
 * month step when the new card doesn't have it. Without JavaScript the links
 * simply load. Also the zone menu: search, offsets, Enter and Escape, closing
 * on a click away.
 */
const SWAP_SCRIPT = `<script>(function(){
var pending=null;
function go(href,push){var card=document.querySelector(".booker");if(!card){location.href=href;return}
if(pending)pending.abort();var c=new AbortController();pending=c;card.setAttribute("aria-busy","true");
var was=place(document.activeElement);
fetch(href,{signal:c.signal,credentials:"same-origin"}).then(function(r){if(!r.ok)throw new Error(String(r.status));return r.text()}).then(function(html){
var doc=new DOMParser().parseFromString(html,"text/html"),next=doc.querySelector(".booker");if(!next){location.href=href;return}
card.replaceWith(next);document.title=doc.title;if(push)history.pushState(null,"",href);pending=null;
var focus=was&&(next.querySelector(was)||next.querySelector("a.step"));if(focus)focus.focus({preventScroll:true});
var t=document.getElementById("times");if(t&&href.indexOf("#times")>=0&&t.getBoundingClientRect().top>innerHeight-120)t.scrollIntoView({behavior:"smooth",block:"start"});
}).catch(function(e){if(e.name!=="AbortError")location.href=href})}
function place(a){if(!a||!a.closest(".booker"))return null;if(a.closest("#zones"))return "#zones summary";if(a.closest(".toggle"))return ".toggle a[aria-current]";
var l=a.getAttribute("aria-label");return l?'[aria-label="'+CSS.escape(l)+'"]':"a.step"}
function zones(){return document.getElementById("zones")}
function filter(d){var v=d.querySelector("input").value.toLowerCase().replace(/[_\\s]+/g," ");[].forEach.call(d.querySelectorAll("a[data-z]"),function(a){a.parentNode.hidden=v!==""&&a.textContent.toLowerCase().indexOf(v)<0});d.querySelector("p").textContent=d.querySelector("li:not([hidden])")?"":"No time zone has that name."}
function offsets(d){if(d.dataset.labelled)return;d.dataset.labelled="1";var now=new Date();[].forEach.call(d.querySelectorAll("a[data-z]"),function(a){try{var p=new Intl.DateTimeFormat("en-US",{timeZone:a.dataset.z,timeZoneName:"shortOffset"}).formatToParts(now).find(function(x){return x.type==="timeZoneName"});a.querySelector("small").textContent=p?p.value:""}catch(e){}})}
document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[data-swap]");
if(a&&e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){e.preventDefault();var d=zones();if(d)d.open=false;go(a.href,true);return}
var z=zones();if(z&&z.open&&!z.contains(e.target))z.open=false});
document.addEventListener("toggle",function(e){var d=e.target;if(d.id!=="zones"||!d.open)return;offsets(d);var q=d.querySelector("input");q.value="";filter(d);q.focus();var c=d.querySelector("a[aria-current]");if(c)c.scrollIntoView({block:"center"})},true);
document.addEventListener("input",function(e){var d=zones();if(d&&e.target===d.querySelector("input"))filter(d)});
document.addEventListener("keydown",function(e){var d=zones();if(!d||e.target!==d.querySelector("input"))return;
if(e.key==="Enter"){e.preventDefault();var f=[].find.call(d.querySelectorAll("a[data-z]"),function(a){return !a.parentNode.hidden});if(f){d.open=false;go(f.href,true)}}
if(e.key==="Escape"){d.open=false;d.querySelector("summary").focus()}});
addEventListener("popstate",function(){go(location.href,false)});
})();</script>`;

const isLink = (location: string) => /^https?:\/\//iu.test(location);

/** A link as the site it goes to: the full address comes with the invitation. */
const placeLabel = (location: string) => {
  if (!isLink(location)) return location;

  try {
    return new URL(location).hostname;
  } catch {
    return location;
  }
};

/** Where the meeting is, for its guest: a call's address to open. */
const placeHtml = (location: string) =>
  /^https?:\/\/\S+$/iu.test(location)
    ? `<a href="${escape(location)}" target="_blank" rel="noopener noreferrer">${escape(location)}</a>`
    : escape(location);

/** Who, what, how long and where: the left side of every booking step. */
function infoPanel(props: {
  hostName: string;
  hostHref: string;
  type: BookingTypeRow;
  /** How long a booking being moved is: the page's length may have changed since. */
  minutes?: number | undefined;
  when?: string;
  zone: string;
}) {
  const { type } = props;

  const facts = [
    props.when
      ? `<li class="when">${icon("calendar")}<span>${props.when}</span></li>`
      : "",
    `<li>${icon("clock")}<span>${props.minutes ?? type.duration} min</span></li>`,
    type.location
      ? `<li>${icon(isLink(type.location) ? "video" : "pin")}<span>${escape(placeLabel(type.location))}</span></li>`
      : "",
    `<li>${icon("globe")}${props.zone}</li>`,
  ].join("");

  return `<aside class="info"><a class="host" href="${props.hostHref}"><span class="avatar" aria-hidden="true">${escape(initials(props.hostName))}</span><span>${escape(props.hostName)}</span></a><h1>${escape(type.title)}</h1>${
    type.description
      ? `<p class="about">${linkedHtml(type.description)}</p>`
      : ""
  }<ul class="facts">${facts}</ul></aside>`;
}

const turnstileOn = (env: Env) =>
  Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);

async function turnstilePassed(c: Context<AppEnv>, token: string) {
  if (!turnstileOn(c.env)) return true;

  if (!token) return false;
  const body = new FormData();
  body.set("secret", c.env.TURNSTILE_SECRET_KEY ?? "");
  body.set("response", token);
  body.set("remoteip", clientAddress(c.req.raw));

  const answer = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    { method: "POST", body }
  );

  const result: { success?: boolean } = await answer.json();

  return result.success === true;
}

const wallClockOf = (dayMs: number) => {
  const date = new Date(dayMs);

  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
};

/** Midnight starting a "YYYY-MM-DD" day in the zone. */
const midnight = (dayMs: number, timeZone: string) =>
  zonedToUtc(
    { ...wallClockOf(dayMs), hour: 0, minute: 0, second: 0 },
    timeZone
  );

/** The first day of the month a day is in, as a `wallClockMs` midnight. */
const monthOf = (dayMs: number) => {
  const { year, month } = wallClockOf(dayMs);

  return Date.UTC(year, month - 1, 1);
};

const nextMonth = (monthMs: number) => {
  const { year, month } = wallClockOf(monthMs);

  return Date.UTC(year, month, 1);
};

const previousMonth = (monthMs: number) => {
  const { year, month } = wallClockOf(monthMs);

  return Date.UTC(year, month - 2, 1);
};

/** A "YYYY-MM" month, or null if it isn't one. */
const parseMonth = (value: string | null) =>
  value && /^\d{4}-\d{2}$/u.test(value) ? parseIsoDate(`${value}-01`) : null;

const monthParam = (monthMs: number) => isoDate(monthMs).slice(0, 7);

const monthTitle = (monthMs: number) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(monthMs);

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * A month of free times, in the guest's zone: days with a time are links, the
 * picked day lists its times. `month` and `date` choose what's shown, so the
 * page works without JavaScript.
 */
async function slotsPage(
  c: Context<AppEnv>,
  handle: string,
  slug: string,
  error = "",
  url = new URL(c.req.url)
) {
  const db = createDb(c.env.DB);
  const found = await findType(db, handle, slug);

  if (!found?.type) return notFound();
  const { type, name: hostName } = found;
  const base = basePath(c);
  const view = viewOf(url, type.timeZone);
  const { timeZone } = view;
  const reschedule = url.searchParams.get("reschedule");
  const moving = reschedule ? await bookingOfToken(db, reschedule) : null;

  if (
    reschedule &&
    (!moving ||
      moving.booking.status !== "confirmed" ||
      moving.type.id !== type.id)
  ) {
    return notFound();
  }

  const slot = Number(url.searchParams.get("slot"));

  if (Number.isFinite(slot) && slot > 0 && !moving) {
    return formPage(c, { handle, type, hostName, slot, url, error });
  }

  const now = Date.now();
  const today = parseIsoDate(localDay(now, timeZone)) ?? 0;
  const asked = parseIsoDate(url.searchParams.get("date") ?? "");
  const thisMonth = monthOf(today);

  const month = Math.max(
    thisMonth,
    parseMonth(url.searchParams.get("month")) ??
      (asked === null ? thisMonth : monthOf(asked))
  );

  const after = nextMonth(month);

  const slots = await slotsFor(
    db,
    type,
    midnight(month, timeZone),
    midnight(after, timeZone),
    moving?.booking ?? null
  );

  const days = new Map<string, number[]>();

  for (const start of slots) {
    const day = localDay(start, timeZone);
    days.set(day, [...(days.get(day) ?? []), start]);
  }

  const picked =
    asked !== null && monthOf(asked) === month
      ? asked
      : parseIsoDate([...days.keys()][0] ?? "");

  const noonOf = (day: number) => midnight(day, timeZone) + DAY_MS / 2;

  const link = (params: Record<string, string | null>, hash = "") => {
    const next = new URL(url);

    for (const [key, value] of Object.entries(params)) {
      if (value === null) next.searchParams.delete(key);
      else next.searchParams.set(key, value);
    }

    next.searchParams.set("tz", timeZone);

    return escape(`${next.pathname}${next.search}${hash}`);
  };

  // Weeks start on Monday.
  const lead = (new Date(month).getUTCDay() + 6) % 7;
  const length = (after - month) / DAY_MS;

  const cells = [
    ...WEEKDAYS.map(
      (day) => `<span class="wd" aria-hidden="true">${day}</span>`
    ),
    ...Array.from({ length: lead }, () => `<span></span>`),
    ...Array.from({ length }, (_, index) => {
      const day = month + index * DAY_MS;
      const iso = isoDate(day);
      const count = days.get(iso)?.length ?? 0;
      const isToday = day === today ? " today" : "";
      const label = dayLabel(noonOf(day), timeZone);

      return count === 0
        ? `<span class="day${isToday}" aria-label="${escape(`${label}, no free times`)}">${index + 1}</span>`
        : `<a data-swap class="day${isToday}" href="${link({ month: monthParam(month), date: iso }, "#times")}"${day === picked ? ' aria-current="date"' : ""} aria-label="${escape(`${label}, ${count} free ${count === 1 ? "time" : "times"}`)}">${index + 1}</a>`;
    }),
  ].join("");

  const later = midnight(after, timeZone) < now + type.horizon * DAY_MS;
  const [monthName, year] = monthTitle(month).split(" ");

  const steps = `<div class="steps">${
    month > thisMonth
      ? `<a data-swap class="step" href="${link({ month: monthParam(previousMonth(month)), date: null })}" aria-label="Previous month">${icon("left")}</a>`
      : `<span class="step" aria-hidden="true">${icon("left")}</span>`
  }${
    later
      ? `<a data-swap class="step" href="${link({ month: monthParam(after), date: null })}" aria-label="Next month">${icon("right")}</a>`
      : `<span class="step" aria-hidden="true">${icon("right")}</span>`
  }</div>`;

  const starts = picked === null ? [] : (days.get(isoDate(picked)) ?? []);

  const clockToggle = `<nav class="toggle" aria-label="Clock"><a data-swap href="${link({ clock: null })}"${view.h24 ? "" : ' aria-current="true"'}>12h</a><a data-swap href="${link({ clock: "24" })}"${view.h24 ? ' aria-current="true"' : ""}>24h</a></nav>`;

  const heading =
    picked === null
      ? `<h2>${escape(monthName ?? "")}</h2>`
      : `<h2>${escape(format({ weekday: "short" })(noonOf(picked), timeZone))} <span>${new Date(picked).getUTCDate()}</span></h2>`;

  // With what's shown, for the days again if the time was just taken.
  const moveAction = `${base}/manage/${escape(reschedule ?? "")}/move${escape(
    `?date=${isoDate(picked ?? today)}&${viewQuery(view)}`
  )}`;

  const list =
    picked === null
      ? `<p class="empty">No free times in ${escape(monthName ?? "")}.${
          later
            ? ` <a data-swap href="${link({ month: monthParam(after), date: null })}">See ${escape(monthTitle(after))}</a>`
            : ""
        }</p>`
      : starts.length === 0
        ? `<p class="empty">No free times on this day.</p>`
        : `<ul class="slots">${starts
            .map(
              (start) =>
                `<li>${
                  moving
                    ? `<form method="post" action="${moveAction}"><input type="hidden" name="slot" value="${start}"><button class="slot" type="submit">${escape(timeLabel(start, view))}</button></form>`
                    : `<a class="slot" href="${link({ slot: String(start) })}">${escape(timeLabel(start, view))}</a>`
                }</li>`
            )
            .join("")}</ul>`;

  const movingNote = moving
    ? `<p class="note">Pick a new time. You're booked for <b>${escape(`${fullDayLabel(moving.booking.startAt, timeZone)}, ${timeLabel(moving.booking.startAt, view)}`)}</b>.</p>`
    : "";

  return page(
    `${type.title} with ${hostName}`,
    `${viewScript(url)}<div class="card booker three">${infoPanel({
      hostName,
      hostHref: `${base}/${escape(handle)}`,
      type,
      minutes:
        moving === null
          ? undefined
          : (moving.booking.endAt - moving.booking.startAt) / 60_000,
      zone: zonePicker(url, view),
    })}<section class="calendar" aria-label="Days">${alertBox(error)}${movingNote}<div class="month"><h2>${escape(monthName ?? "")} <span>${escape(year ?? "")}</span></h2>${steps}</div><div class="days">${cells}</div></section><section class="times" id="times" aria-label="Times"><div class="times-head">${heading}${clockToggle}</div>${list}</section></div>${SWAP_SCRIPT}`,
    200,
    true
  );
}

function formPage(
  c: Context<AppEnv>,
  props: {
    handle: string;
    type: BookingTypeRow;
    hostName: string;
    slot: number;
    url: URL;
    error: string;
    values?: { name?: string; email?: string; notes?: string };
  }
) {
  const { handle, type, hostName, slot, error, values = {} } = props;
  const base = basePath(c);
  const view = viewOf(props.url, type.timeZone);
  const siteKey = turnstileOn(c.env) ? (c.env.TURNSTILE_SITE_KEY ?? "") : "";
  // The slot's day. The form posts there too: were the time just taken, the
  // days show at an address that keeps the day, the zone and the clock.
  const back = new URL(props.url);
  back.searchParams.delete("slot");
  back.searchParams.set("tz", view.timeZone);
  back.searchParams.set("date", localDay(slot, view.timeZone));
  back.searchParams.delete("month");
  const days = escape(`${back.pathname}${back.search}`);

  const when = `${escape(fullDayLabel(slot, view.timeZone))}<br>${escape(span(slot, slot + type.duration * 60_000, view))}`;

  return page(
    `${type.title} with ${hostName}`,
    `<div class="card booker">${infoPanel({
      hostName,
      hostHref: `${base}/${escape(handle)}`,
      type,
      when,
      zone: `<span>${escape(zoneText(view.timeZone))}</span>`,
    })}<section class="form-side">${alertBox(error)}<form class="form" method="post" action="${days}"><input type="hidden" name="slot" value="${slot}">
<label class="field"><b>Your name <i>*</i></b><input name="name" required maxlength="120" autocomplete="name" value="${escape(values.name ?? "")}"></label>
<label class="field"><b>Email address <i>*</i></b><input name="email" type="email" required maxlength="254" autocomplete="email" value="${escape(values.email ?? "")}"></label>
<label class="field"><b>Additional notes</b><textarea name="notes" maxlength="2000" placeholder="Please share anything that will help prepare for our meeting.">${escape(values.notes ?? "")}</textarea></label>
<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
${siteKey ? `<div class="cf-turnstile" data-sitekey="${escape(siteKey)}"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script><noscript><p>Turn on JavaScript to book: it checks that you're a person.</p></noscript>` : ""}
<div class="form-foot"><a class="btn" href="${days}">Back</a><button class="btn btn-brand" type="submit">Confirm</button></div></form></section></div>`,
    200,
    true
  );
}

function managePage(
  url: URL,
  base: string,
  handle: string,
  found: NonNullable<Awaited<ReturnType<typeof bookingOfToken>>>,
  /** Everyone who'll be there for the host's side. */
  hosts: readonly string[],
  token: string,
  note: string,
  /** Whether the guest gets mail about it: the page's type may email no one. */
  emails: boolean
) {
  const { booking, type, hostName } = found;
  const view = viewOf(url, type.timeZone);
  const past = booking.startAt <= Date.now();
  const cancelled = booking.status === "cancelled";
  const asking = url.searchParams.get("cancel") === "1" && !cancelled && !past;
  const handlePath = `${base}/manage/${escape(token)}`;
  const keep = escape(viewQuery(view));

  const [mark, title, lead] = cancelled
    ? [`<p class="mark off">${icon("x")}</p>`, "This meeting is cancelled", ""]
    : past
      ? [
          `<p class="mark plain">${icon("calendar")}</p>`,
          "This meeting has started",
          "It can't be changed any more.",
        ]
      : [
          `<p class="mark ok">${icon("check")}</p>`,
          note === "moved"
            ? "This meeting is rescheduled"
            : "This meeting is scheduled",
          note === "" || !emails
            ? ""
            : "We sent you an email with a calendar invitation.",
        ];

  const when = `<b>${escape(fullDayLabel(booking.startAt, view.timeZone))}</b>${escape(span(booking.startAt, booking.endAt, view))} <span>(${escape(zoneLabel(booking.startAt, view.timeZone))})</span>`;

  const rows = [
    ["What", `${escape(type.title)} with ${escape(hostName)}`],
    ["When", cancelled ? `<s>${when}</s>` : when],
    [
      "Who",
      `${hosts.map((name) => `<b>${escape(name)}<span class="pill">Host</span></b>`).join("")}<b>${escape(booking.guestName)}</b>${escape(booking.guestEmail)}`,
    ],
    ...(type.location ? [["Where", placeHtml(type.location)]] : []),
    ...(booking.notes
      ? [["Notes", `<span class="about">${escape(booking.notes)}</span>`]]
      : []),
  ]
    .map(([term, value]) => `<dt>${term}</dt><dd>${value}</dd>`)
    .join("");

  const moveHref = `${base}/${escape(handle)}/${escape(type.slug)}?reschedule=${escape(token)}&amp;date=${localDay(booking.startAt, view.timeZone)}&amp;${keep}`;

  // A page turned off, or without an address, offers no times to move to.
  const movable = type.enabled && handle !== "";

  const actions = cancelled
    ? movable
      ? `<p class="change"><a href="${base}/${escape(handle)}/${escape(type.slug)}?${keep}">Book another time</a></p>`
      : ""
    : past
      ? ""
      : asking
        ? `<div class="confirm"><p>Cancel this meeting? ${escape(hostName)} will be told.</p><div><a class="btn btn-line" href="${handlePath}?${keep}">Keep it</a><form method="post" action="${handlePath}/cancel?${keep}"><button class="btn btn-danger" type="submit">Cancel meeting</button></form></div></div>`
        : `<p class="change">Need to make a change? ${movable ? `<a href="${moveHref}">Reschedule</a> or ` : ""}<a href="${handlePath}?cancel=1&amp;${keep}">Cancel</a></p>`;

  return page(
    title,
    `${viewScript(url)}<div class="card done center">${mark}<h1>${escape(title)}</h1>${
      lead ? `<p class="lead">${escape(lead)}</p>` : ""
    }<dl class="rows">${rows}</dl>${actions}</div>`
  );
}

async function renderManage(c: Context<AppEnv>, token: string, note = "") {
  const db = createDb(c.env.DB);
  const found = await bookingOfToken(db, token);

  if (!found) return notFound();
  const handle = await handleFor(db, ownerOf(found.type));

  const [event] = await db
    .select({ organizer: events.organizer })
    .from(events)
    .where(eq(events.id, found.booking.eventId ?? ""));

  return managePage(
    new URL(c.req.url),
    basePath(c),
    handle ?? "",
    found,
    await hostNames(db, found.booking),
    token,
    note,
    Boolean(event?.organizer?.mailboxId)
  );
}

const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { location } });

/** Where the pages' links start on the host serving this request: "" on their own, /book on the workspace's. */
const basePath = (c: Context<AppEnv>) =>
  new URL(c.req.url).hostname === bookingHost(c.env) ? "" : BOOKING_PATH;

/** The days to move a booking to, with the request's day, zone and clock; null once it has no page. */
async function moveAddress(c: Context<AppEnv>, token: string) {
  const db = createDb(c.env.DB);
  const found = await bookingOfToken(db, token);
  const handle = found && (await handleFor(db, ownerOf(found.type)));

  if (!found || !handle) return null;
  const { slug } = found.type;
  const url = new URL(c.req.url);
  url.pathname = `${basePath(c)}/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`;
  url.searchParams.set("reschedule", token);

  return { handle, slug, url };
}

/**
 * A page's own address, for one typed with a "/" at its end or the capital
 * a phone begins with: handles and slugs have small letters alone. A
 * booking's token keeps its letters.
 */
function tidyPath(pathname: string, base: string) {
  const [first = "", second = "", ...rest] = pathname
    .slice(base.length)
    .split("/")
    .filter(Boolean);

  const handle = first.toLowerCase();

  const parts = [
    handle,
    handle === "manage" ? second : second.toLowerCase(),
    ...rest,
  ].filter(Boolean);

  return parts.length === 0 ? base || "/" : `${base}/${parts.join("/")}`;
}

/** The pages, at /book on the workspace's hostname, or at the root of their own. */
const pages = new Hono<AppEnv>()
  .get("*", (c, next) => {
    const { pathname, search } = new URL(c.req.url);
    const tidy = tidyPath(pathname, basePath(c));

    return tidy === pathname ? next() : c.redirect(`${tidy}${search}`, 302);
  })
  .get("/", () => notFound())
  .get("/manage/:token", (c) => {
    const note =
      c.req.query("done") === "1"
        ? "done"
        : c.req.query("moved") === "1"
          ? "moved"
          : "";

    return renderManage(c, c.req.param("token"), note);
  })
  .post("/manage/:token/cancel", async (c) => {
    if (
      await overRateLimit(
        c,
        "RATE_LIMIT_20",
        "booking-manage",
        clientAddress(c.req.raw)
      )
    ) {
      return tooMany();
    }

    const db = createDb(c.env.DB);
    const token = c.req.param("token");
    const found = await bookingOfToken(db, token);

    if (!found) return notFound();

    if (
      found.booking.status === "confirmed" &&
      found.booking.startAt > Date.now()
    ) {
      await cancelBooking(c.env, found.booking.id, "guest");
    }

    const view = viewOf(new URL(c.req.url), found.type.timeZone);

    return redirect(
      `${basePath(c)}/manage/${encodeURIComponent(token)}?${viewQuery(view)}`
    );
  })
  .post("/manage/:token/move", async (c) => {
    if (
      await overRateLimit(
        c,
        "RATE_LIMIT_20",
        "booking-manage",
        clientAddress(c.req.raw)
      )
    ) {
      return tooMany();
    }

    const token = c.req.param("token");
    const form = await c.req.formData();
    const slot = Number(form.get("slot"));

    try {
      await moveBooking(
        c.env,
        bookingBase(c.env),
        token,
        slot,
        new URL(c.req.url).searchParams.has("tz")
          ? viewOf(new URL(c.req.url), "UTC").timeZone
          : null
      );
    } catch (error) {
      if (error instanceof CalendarError) {
        const again = await moveAddress(c, token);

        if (!again) return notFound();

        return slotsPage(c, again.handle, again.slug, error.message, again.url);
      }

      throw error;
    }

    // Only to keep the guest's view: without a zone the page takes the browser's.
    const url = new URL(c.req.url);

    return redirect(
      `${basePath(c)}/manage/${encodeURIComponent(token)}?moved=1${url.searchParams.has("tz") ? `&${viewQuery(viewOf(url, "UTC"))}` : ""}`
    );
  })
  // A refused move shows the days here: Back and a reload find them again.
  .get("/manage/:token/move", async (c) => {
    const again = await moveAddress(c, c.req.param("token"));

    return again
      ? redirect(`${again.url.pathname}${again.url.search}`)
      : notFound();
  })
  .get("/:handle", async (c) => {
    const handle = c.req.param("handle");
    const found = await findType(createDb(c.env.DB), handle, null);

    // With every page off, the address shows nothing, not even a name.
    if (!found || found.types.length === 0) return notFound();

    const items = found.types
      .map(
        (type) =>
          `<li><a href="${basePath(c)}/${escape(handle)}/${escape(type.slug)}"><b>${escape(type.title)}</b>${
            type.description
              ? `<p class="about">${escape(type.description.split("\n")[0] ?? "")}</p>`
              : ""
          }<span class="pill">${icon("clock")}${type.duration} min</span></a></li>`
      )
      .join("");

    return page(
      found.name,
      `<header class="profile"><span class="avatar big" aria-hidden="true">${escape(initials(found.name))}</span><h1>${escape(found.name)}</h1></header><ul class="card types">${items}</ul>`
    );
  })
  .get("/:handle/:slug", (c) =>
    slotsPage(c, c.req.param("handle"), c.req.param("slug"))
  )
  .post("/:handle/:slug", async (c) => {
    const handle = c.req.param("handle");
    const slug = c.req.param("slug");
    const db = createDb(c.env.DB);
    const found = await findType(db, handle, slug);

    if (!found?.type) return notFound();
    const { type, name: hostName } = found;
    const form = await c.req.formData();
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const slot = Number(field("slot"));
    const url = new URL(c.req.url);

    const values = {
      // One line: a name goes in headings, notifications and calendar files.
      name: field("name")
        .replaceAll(/\p{Cc}+/gu, " ")
        .trim()
        .slice(0, 120),
      email: field("email").toLowerCase(),
      notes: field("notes").slice(0, 2000),
    };

    const again = (message: string, status = 400) => {
      const filled = formPage(c, {
        handle,
        type,
        hostName,
        slot,
        url,
        error: message,
        values,
      });

      return new Response(filled.body, { status, headers: filled.headers });
    };

    if (
      await overRateLimit(
        c,
        "RATE_LIMIT_10",
        "booking",
        clientAddress(c.req.raw)
      )
    ) {
      return again(
        "Too many bookings from here. Wait a minute and try again.",
        429
      );
    }

    // Filled in by bots only.
    if (field("website") !== "") {
      return again("Something went wrong. Try again.");
    }

    if (!Number.isFinite(slot) || slot <= 0) {
      return slotsPage(c, handle, slug, "Pick a time first.");
    }

    if (values.name === "") return again("Your name is required.");

    if (!emailSchema.safeParse(values.email).success) {
      return again("Enter a valid email address.");
    }

    if (!(await turnstilePassed(c, field("cf-turnstile-response")))) {
      return again("Confirm you're a person and try again.");
    }

    try {
      const { token } = await book(
        c.env,
        bookingBase(c.env),
        { type, name: hostName },
        { ...values, timeZone: viewOf(url, type.timeZone).timeZone },
        slot
      );

      return redirect(
        `${basePath(c)}/manage/${encodeURIComponent(token)}?done=1&${viewQuery(viewOf(url, type.timeZone))}`
      );
    } catch (error) {
      if (error instanceof CalendarError) {
        return slotsPage(c, handle, slug, error.message);
      }

      throw error;
    }
  });

/**
 * On the workspace's hostname, at /book; once the pages have a hostname of
 * their own, a page load there goes to the same page on it.
 */
export const bookingRoutes = new Hono<AppEnv>()
  .get(`${BOOKING_PATH}/*`, (c, next) => {
    const host = bookingHost(c.env);

    if (host === undefined) return next();
    const url = new URL(c.req.url);

    // 302, not 301: a browser keeps a 301 for good, and the hostname may
    // be taken away again.
    return c.redirect(
      `https://${host}${url.pathname.slice(BOOKING_PATH.length)}${url.search}`,
      302
    );
  })
  .route(BOOKING_PATH, pages);

/** The pages on their own hostname (`Calendar({ bookingHostname })`). */
export const bookingHostRoutes = new Hono<AppEnv>().route("/", pages);
