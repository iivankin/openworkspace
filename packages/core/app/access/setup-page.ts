import { Component } from "effect/ui";

import "../styles/access.css";

import type { AreaView, PublicAreaContext } from "../modules/area.ts";
import { accessFallback } from "./access-card.ts";

const SetupForm = Component.lazy("SetupForm", () =>
  import("./setup-form.ts").then((m) => m.SetupForm)
);

/** First-run setup: the first administrator's name and address, then a passkey. */
export const SetupPage: AreaView<PublicAreaContext> = (h, context) =>
  SetupForm(h, {
    props: { logoUrl: context.logoUrl, entry: context.entry },
    fallback: accessFallback(h, "setup"),
  });
