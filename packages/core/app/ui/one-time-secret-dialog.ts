import { Redacted, Schema } from "effect";
import type { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import { X } from "lucide";

import { Icon } from "../components/icon.ts";
import { CopyButton } from "./copy-button.ts";

/**
 * A secret in a Model or a message: logs show `<redacted>`, and history never
 * keeps it. The view alone reads it.
 */
export const Secret = Schema.Redacted(Schema.String);

/**
 * The one way a secret shown only once is handed over (a webhook's signing
 * secret, an app's client secret): a dialog that stays until it's closed.
 * The caller owns the secret (`restore` clears it, so the rest of the page
 * still comes back) and gets `onClose` for Esc, the backdrop, × and Done.
 */
export const OneTimeSecretDialog = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    /** The secret; null closes the dialog. */
    readonly secret: typeof Secret.Type | null;
    /** What it is, e.g. "signing secret". */
    readonly what: string;
    /** Where it goes, e.g. "the receiving service". */
    readonly where: string;
    /** What goes in beside it, each to copy, e.g. the user name and server. */
    readonly details?: readonly {
      readonly label: string;
      readonly value: string;
    }[];
    readonly onClose: M;
  }
) =>
  Dialog(h, {
    key: options.key,
    props: { open: options.secret !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.onClose,
      Settled: () => undefined,
    },
    view: (dialog) =>
      h.div.style({ display: "contents" }).children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(h.div.class("backdrop")),
          dialog.viewport(h.div.class("viewport")).children(
            dialog.popup(h.div.class("dlg secret-dlg")).children(
              h.header.class("dlg-head").children(
                dialog.title(h.h3).children(`Copy the ${options.what}`),
                dialog
                  .close(
                    h.button.class("dlg-x").attrs({
                      type: "button",
                      "aria-label": "Close",
                    })
                  )
                  .children(Icon(h, X))
              ),
              dialog
                .description(h.p.class("sub2"))
                .children(
                  `It won't be shown again. Store it in ${options.where} before closing this window.`
                ),
              (options.details ?? []).length > 0 &&
                h.dl.class("secret-details").children(
                  (options.details ?? []).map((detail) =>
                    h.div.key(detail.label).children(
                      h.dt(detail.label),
                      h.dd.class("secret-box").children(
                        h.code.class("code").children(detail.value),
                        CopyButton(h, {
                          key: `${options.key}-copy-${detail.label}`,
                          props: {
                            text: detail.value,
                            label: `Copy ${detail.label.toLowerCase()}`,
                          },
                        })
                      )
                    )
                  )
                ),
              (options.details ?? []).length > 0 &&
                h.p
                  .class("secret-label")
                  .children(
                    options.what.charAt(0).toUpperCase() + options.what.slice(1)
                  ),
              h.div.class("secret-box").children(
                h.code
                  .class("code")
                  .children(
                    options.secret === null
                      ? ""
                      : Redacted.value(options.secret)
                  ),
                options.secret !== null &&
                  CopyButton(h, {
                    key: `${options.key}-copy`,
                    props: {
                      text: Redacted.value(options.secret),
                      label: `Copy ${options.what}`,
                    },
                  })
              ),
              h.footer.children(
                dialog
                  .close(
                    h.button.class("btn btn-primary").attr("type", "button")
                  )
                  .children("Done")
              )
            )
          )
        )
      ),
  });
