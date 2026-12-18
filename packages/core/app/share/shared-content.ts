import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { Query } from "effect/ui";

import type {
  SharedContent as SharedContentType,
  ShareTarget,
} from "../modules/contract.ts";

// Where public/sw.js keeps what the share sheet posted to /share: keep in step.
const SHARE_CACHE = "open-workspace-share";
const SHARE_ENTRY = "/share/pending";

/** Shared content older than this is dropped unread. */
const SHARE_MAX_AGE_MS = 30 * 60_000;

export const SharedContent = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  files: Schema.Array(Schema.instanceOf(File)),
});

/** A text field of the share, or null when it is empty or a file. */
function text(value: FormDataEntryValue | null) {
  return Predicate.isString(value) && value.trim() !== "" ? value.trim() : null;
}

async function forget() {
  if ("caches" in window) await caches.delete(SHARE_CACHE);
}

/** What the service worker kept from the last share; null when there is none or it is stale (then dropped). */
async function read() {
  if (!("caches" in window)) return null;
  const response = await (await caches.open(SHARE_CACHE)).match(SHARE_ENTRY);

  if (!response) return null;

  if (
    !(
      Date.now() - Number(response.headers.get("x-shared-at")) <
      SHARE_MAX_AGE_MS
    )
  ) {
    await forget();

    return null;
  }

  const form = await response.formData();

  const shared: SharedContentType = {
    title: text(form.get("title")),
    text: text(form.get("text")),
    url: text(form.get("url")),
    // A form without files still posts an empty, unnamed one.
    files: form
      .getAll("files")
      .filter(
        (file): file is File =>
          file instanceof File && (file.name !== "" || file.size > 0)
      ),
  };

  return shared;
}

/**
 * The content the OS share sheet sent, kept in Cache Storage by the service
 * worker until a share target's screen takes it.
 */
export class SharedContentStore extends Context.Service<
  SharedContentStore,
  {
    readonly read: Effect.Effect<SharedContentType | null>;
    readonly forget: Effect.Effect<void>;
  }
>()("share/SharedContentStore") {
  static readonly layerBrowser = Layer.succeed(SharedContentStore)({
    read: Effect.tryPromise(read).pipe(Effect.orElseSucceed(() => null)),
    forget: Effect.tryPromise(forget).pipe(Effect.ignore),
  });
}

/** What was shared and is waiting for a target. */
export class GetSharedContent extends Query.Service<GetSharedContent>()(
  "share/GetSharedContent",
  {
    args: {},
    success: Schema.NullOr(SharedContent),
    staleTime: "Infinity",
  }
) {
  static readonly layer = this.toLayer(
    SharedContentStore.useSync((store) => () => store.read)
  );
}

/**
 * For a share target's screen: what was shared, handed over once (it is
 * dropped as it is read). Null when nothing is waiting.
 */
export async function takeSharedContent() {
  const shared = await read();
  await forget();

  return shared;
}

function baseType(contentType: string) {
  return (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

/** A content type against a pattern: exact, "image/*", or "*" / "*\/*". */
function typeMatches(contentType: string, pattern: string) {
  const wanted = baseType(pattern);

  if (wanted === "*" || wanted === "*/*") return true;
  const type = baseType(contentType);

  return wanted.endsWith("/*")
    ? type.startsWith(wanted.slice(0, -1))
    : type === wanted;
}

/**
 * Whether a target takes what was shared: with files, each must match one
 * of its patterns (`files: true` takes any); without, it must take text.
 * Nothing shared goes nowhere.
 */
export function shareAccepted(
  accepts: ShareTarget["accepts"],
  shared: SharedContentType
) {
  if (shared.files.length > 0) {
    const files = accepts.files ?? false;

    if (files === true) return true;

    if (files === false) return false;

    return shared.files.every((file) =>
      files.some((pattern) => typeMatches(file.type, pattern))
    );
  }

  return (
    (shared.title ?? shared.text ?? shared.url) !== null &&
    accepts.text === true
  );
}
