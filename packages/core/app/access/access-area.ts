import { Component } from "effect/ui";
import type { Html } from "effect/ui/html";

import "../styles/access.css";

import type { AreaView, PublicAreaContext } from "../modules/area.ts";
import { accessFallback } from "./access-card.ts";

const AccessLinkPage = Component.lazy("AccessLinkPage", () =>
  import("./access-link-page.ts").then((m) => m.AccessLinkPage)
);

/** Invitation and recovery links: who the link is for, then a passkey. Signed-in visitors go home. */
export const AccessArea: AreaView<PublicAreaContext> = <M>(
  h: Html.H<M>,
  context: PublicAreaContext
) => {
  const { route } = context;

  if (route._tag !== "Invite" && route._tag !== "Recover") {
    return h.main.class("signin");
  }

  return AccessLinkPage(h, {
    key: `${route._tag}-${route.params.token}`,
    props: {
      kind: route._tag === "Invite" ? "invitation" : "recovery",
      token: route.params.token,
      signedIn: context.signedIn,
      logoUrl: context.logoUrl,
    },
    fallback: accessFallback(h),
  });
};
