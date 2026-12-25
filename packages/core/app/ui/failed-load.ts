import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { LoadFailed } from "./blocks.ts";
import { RefetchQuery } from "./refetch-query.ts";

const FailedLoadMessage = UiSchema.TaggedEnum({ ClickedRetry: {} });

/**
 * `LoadFailed` for `query`, whose Retry loads it again by itself, so a page
 * needs no message for it:
 *
 *     const SessionsFailed = FailedLoad("settings/SessionsFailed", GetSessions);
 *     SessionsFailed(h, { key: "failed", props: { what: "your sessions" } });
 */
export const FailedLoad = <const Name extends string>(
  name: Name,
  query: Parameters<typeof RefetchQuery>[1]
) => {
  const Refetch = RefetchQuery(`${name}/refetch`, query);

  return Html.component({
    name,
    props: Schema.Struct({
      what: Schema.String,
      message: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
    }),
    model: Schema.Null,
    message: FailedLoadMessage,
  }).make({
    init: () => null,
    update: { ClickedRetry: ($) => $.run(Refetch.make({})) },
    view: (h) =>
      LoadFailed(
        h,
        h.props.what,
        h.props.message,
        FailedLoadMessage.ClickedRetry()
      ),
  });
};
