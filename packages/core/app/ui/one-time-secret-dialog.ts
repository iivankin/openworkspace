import type { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import { X } from "lucide";

import { Icon } from "../components/icon.ts";
import { CopyButton } from "./copy-button.ts";

/**
 * The one way a secret shown only once is handed over (a webhook's signing
 * secret, an app's client secret): a dialog that stays until it's closed.
 * The caller owns the secret (keep it out of history with `restore`) and
 * gets `onClose` for Esc, the backdrop, × and Done.
 */
export const OneTimeSecretDialog = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    /** The secret; null closes the dialog. */
    readonly secret: string | null;
    /** What it is, e.g. "signing secret". */
    readonly what: string;
    /** Where it goes, e.g. "the receiving service". */
    readonly where: string;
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
              h.div.class("secret-box").children(
                h.code.class("code").children(options.secret ?? ""),
                options.secret !== null &&
                  CopyButton(h, {
                    key: `${options.key}-copy`,
                    props: {
                      text: options.secret,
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
