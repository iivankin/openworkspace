import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button, Form } from "effect/ui/kit";
import { X } from "lucide";

import { Icon } from "../components/icon.ts";
import type { HostShared } from "../modules/contract.ts";
import { ActionFailed } from "./action-failed.ts";
import { discardQuestion, GuardedDialog } from "./guarded-dialog.ts";

/**
 * A form in a dialog (a bottom sheet on a phone): title, the sentence under
 * it, the fields, and Cancel beside the action that says what happens. The
 * caller owns `open` and the form's state; submitting sends `onSubmit`,
 * closing (Esc, the backdrop, Cancel, ×) sends `onCancel`. A server refusal
 * that belongs to no field goes in `error`. With `unsaved`, for a form people
 * write a lot in, closing any way but Cancel asks first.
 */
export const FormDialog = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly open: boolean;
    readonly title: string;
    readonly detail?: string | undefined;
    readonly submit: string;
    readonly busy?: boolean;
    readonly error?: string | null;
    readonly danger?: boolean;
    /** Something was entered that closing would lose. */
    readonly unsaved?: boolean;
    /** Leave out Cancel, for a dialog whose only step is done (a link to copy). */
    readonly cancel?: boolean;
    readonly formRef?: Renderer.Ref<HTMLFormElement>;
    readonly onSubmit: M;
    readonly onCancel: M;
    readonly fields: View.Content<M, HostShared>;
  }
) =>
  GuardedDialog(h, {
    key: options.key,
    props: {
      open: options.open,
      // While it saves, the caller refuses to close it.
      unsaved: options.unsaved === true && options.busy !== true,
    },
    onEmit: { RequestedClose: () => options.onCancel },
    view: (guarded) => {
      const { dialog } = guarded;

      // The title and the sentence sit inside the form, a component of its
      // own, so the popup names them itself.
      const titleId = h.id(`${options.key}-dialog-title`);
      const detailId = h.id(`${options.key}-dialog-detail`);

      return h.div.style({ display: "contents" }).children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(h.div.class("backdrop")),
          dialog.viewport(h.div.class("viewport")).children(
            dialog
              .popup(
                h.div.class("dlg form-dlg").attrs({
                  "aria-labelledby": titleId,
                  "aria-describedby":
                    options.detail === undefined ? undefined : detailId,
                })
              )
              .children(
                Form(h, {
                  onEmit: {
                    Submitted: () =>
                      options.busy === true ? undefined : options.onSubmit,
                  },
                  view: (form) =>
                    form
                      .root(
                        options.formRef === undefined
                          ? h.form
                          : h.form.ref(options.formRef)
                      )
                      .attr("novalidate", "")
                      .children(
                        h.header
                          .class("dlg-head")
                          .children(
                            dialog
                              .title(h.h3.id(titleId))
                              .children(options.title)
                          ),
                        options.detail !== undefined &&
                          dialog
                            .description(h.p.id(detailId).class("sub2"))
                            .children(options.detail),
                        // Keyed, so the error coming and going leaves the fields (and their state) alone.
                        options.error != null &&
                          ActionFailed(h, { message: options.error }),
                        h.div
                          .key("fields")
                          .class("fields")
                          .children(options.fields),
                        h.footer.children(
                          options.cancel !== false &&
                            guarded
                              .discard(h.button.class("btn btn-quiet"))
                              .children("Cancel"),
                          // Keeps the focus while it saves: a refusal leaves it there.
                          Button(h, {
                            props: {
                              type: "submit",
                              disabled: options.busy ?? false,
                              focusableWhenDisabled: true,
                            },
                          })
                            .class(
                              "btn",
                              options.danger === true
                                ? "btn-danger"
                                : "btn-primary"
                            )
                            .children(options.submit)
                        ),
                        // Last, though drawn at the top: the dialog opens
                        // with focus on its first field, not on this.
                        dialog
                          .close(
                            h.button.class("dlg-x").attrs({
                              type: "button",
                              "aria-label": "Close",
                            })
                          )
                          .children(Icon(h, X))
                      ),
                })
              )
          )
        ),
        discardQuestion(h, guarded)
      );
    },
  });
