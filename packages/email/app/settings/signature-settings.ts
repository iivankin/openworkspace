import { PageHeader } from "@open-workspace/core/ui";
import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { SignatureCard } from "./signature-card.ts";

/** Settings → Signature: the signed-in person's own signature. */
export const SignatureSettings = Html.component({
  name: "SignatureSettings",
  /** The page's open dialog (`?dialog=`). */
  props: Schema.Struct({ dialog: Schema.NullOr(Schema.String) }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div.class("settings-section mail-settings").children(
      PageHeader(
        h,
        "Signature",
        "Added to messages you send from your own mailboxes. Shared inboxes use the signature their team sets."
      ),
      SignatureCard(h, {
        key: "own",
        props: {
          mailboxId: null,
          label: "Your signature",
          placeholder: "Your name, role, phone…",
          title: "Your signature",
          detail:
            "Also added when you reply or forward, unless you turn that off.",
          dialog: h.props.dialog,
        },
      })
    ),
});
