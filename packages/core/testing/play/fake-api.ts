import { Effect, Layer, Match, Option, Schema } from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { HttpClientRequest } from "effect/http";
import { HttpApi, HttpApiBuilder } from "effect/http-api";
import type { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { AdminAccess } from "../../shared/api/admin.ts";
import { Authenticated, CurrentUser } from "../../shared/api/auth.ts";
import { RejectDeploymentManaged } from "../../shared/api/deployment-managed.ts";
import { apiFailure, ApiFailure } from "../../shared/api/failure.ts";
import { AuthThrottle } from "../../shared/api/groups/access.ts";
import { CoreApi } from "../../shared/api/index.ts";
import type { SessionUser } from "../../shared/api/index.ts";
import { ReadableInputLive } from "../../worker/api/readable-input.ts";
import { readableDecodeErrors } from "../../worker/api/validation.ts";
import { origin } from "./environment.ts";

/** The groups of an HttpApi. */
export type GroupsOf<Api> =
  Api extends HttpApi.HttpApi<string, infer G> ? G : never;

/** Core's groups: what `FakeApi` serves unless told otherwise. */
export type CoreGroups = GroupsOf<typeof CoreApi>;

type GroupId<Groups extends HttpApiGroup.Constraint> =
  HttpApiGroup.Identifier<Groups>;

type EndpointsOf<
  Groups extends HttpApiGroup.Constraint,
  G extends GroupId<Groups>,
> = HttpApiGroup.EndpointsWithIdentifier<Groups, G>;

type EndpointId<
  Groups extends HttpApiGroup.Constraint,
  G extends GroupId<Groups>,
> = HttpApiEndpoint.Identifier<EndpointsOf<Groups, G>>;

type Endpoint<
  Groups extends HttpApiGroup.Constraint,
  G extends GroupId<Groups>,
  E extends EndpointId<Groups, G>,
> = HttpApiEndpoint.WithIdentifier<EndpointsOf<Groups, G>, E>;

/** What a fake endpoint answers: the success body, a failure body, or an Effect of either. */
type Answer<A> = A | ApiFailure | Effect.Effect<A, ApiFailure>;

type Fake<
  Groups extends HttpApiGroup.Constraint,
  G extends GroupId<Groups>,
  E extends EndpointId<Groups, G>,
> = (
  request: HttpApiEndpoint.Request<Endpoint<Groups, G, E>>
) => Answer<HttpApiEndpoint.SuccessWithIdentifier<EndpointsOf<Groups, G>, E>>;

/**
 * Fakes for some endpoints, by group and endpoint, as the API names them:
 * core's by default, `Fakes<CoreGroups | GroupsOf<typeof ModuleApi>>` for
 * core's and a module's.
 */
export type Fakes<Groups extends HttpApiGroup.Constraint = CoreGroups> = {
  readonly [G in GroupId<Groups>]?: {
    readonly [E in EndpointId<Groups, G>]?: Fake<Groups, G, E>;
  };
};

/** An endpoint's request as the server decoded it, of what any fake may read. */
type DecodedRequest = {
  readonly params?: unknown;
  readonly query?: unknown;
  readonly payload?: unknown;
};

/** Every success body: `{ ok: true, ... }`. */
type Body = { readonly ok: boolean };

/** Any one fake, as the server calls it: on the decoded request, for an answer. */
type AnyFake = (request: DecodedRequest) => Answer<Body>;

/** A request the app sent, as the fake server received it. */
export type Sent = {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  /** The JSON body, parsed; undefined without one. */
  readonly body: Option.Option<object>;
};

/** What an intercept answers with: a raw Response, a dropped connection, or nothing (pass it on). */
type Intercepted = Response | "network" | undefined;

/**
 * Answers a request before the API does: a raw `Response` (a 503 without a
 * body, say), "network" for a dropped connection, or undefined to pass it on.
 */
type Intercept = (sent: Sent) => Intercepted | Effect.Effect<Intercepted>;

const isFailure = Schema.is(Schema.Union(ApiFailure));

const jsonBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
);

/** Any HttpApi the fake serves beside core's. */
type AnyApi = HttpApi.Constraint;

/**
 * A guard middleware a module's API declares, as the fake lets requests
 * through it: a payload, query or params that don't decode are answered
 * with the readable 400 the Worker gives. For `Middleware.of(passGuard)`.
 */
export const passGuard = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  readableDecodeErrors(effect);

/**
 * The app's JSON API, faked in memory. The app's `HttpClient` hands each
 * request to `CoreApi` (and the modules' APIs given as `apis`) served by
 * `HttpApiBuilder`, whose handlers are the test's fakes, so requests and
 * responses go through the same Schemas, status codes and `{ ok, error }`
 * bodies as the Worker's. The stack tests cover the real handlers; these
 * cover what the app does with their answers.
 *
 * An endpoint without a fake answers 500 and is listed in `unanswered`, which
 * `playApp` checks at the end of a test.
 */
export class FakeApi<Groups extends HttpApiGroup.Constraint = CoreGroups> {
  /** Who the session cookie belongs to; null when signed out. */
  user: SessionUser | null;
  /** Every request the app sent, oldest first. */
  readonly sent: Sent[] = [];
  /** Requests no fake answered. */
  readonly unanswered: string[] = [];
  /** The fakes, the latest `answer` last. */
  private readonly fakes: Fakes<Groups>[] = [];
  private intercepts: Intercept[] = [];
  /** The APIs served: core's, then the modules'. */
  readonly apis: readonly AnyApi[];
  /** The modules' own middlewares (their guards), as the fake runs them. */
  readonly middleware: Layer.Layer<never>;

  /**
   * `apis` are the modules' APIs served beside core's, and `middleware`
   * provides the middlewares they declare besides core's `Authenticated`
   * (a module's guard: `Layer.succeed(Guard)(Guard.of(passGuard))`).
   */
  constructor(
    user: SessionUser | null,
    options: {
      readonly apis?: readonly AnyApi[];
      readonly middleware?: Layer.Layer<never>;
    } = {}
  ) {
    this.user = user;
    this.apis = [CoreApi, ...(options.apis ?? [])];
    this.middleware = options.middleware ?? Layer.empty;
  }

  /** Answers with these fakes from now on, over the ones given before. */
  answer(fakes: Fakes<Groups>) {
    this.fakes.push(fakes);
  }

  /** Answers requests before the API does, until the returned function removes it. */
  intercept(intercept: Intercept) {
    this.intercepts.push(intercept);

    return () => {
      this.intercepts = this.intercepts.filter((item) => item !== intercept);
    };
  }

  /** The requests sent to `method path`, oldest first. */
  requests(method: string, path: string | RegExp) {
    return this.sent.filter(
      (sent) =>
        sent.method === method &&
        (path instanceof RegExp ? path.test(sent.path) : sent.path === path)
    );
  }

  /** The JSON bodies sent to `method path`, oldest first. */
  bodies(method: string, path: string | RegExp) {
    return this.requests(method, path).flatMap((sent) =>
      Option.toArray(sent.body)
    );
  }

  /** The latest fake for an endpoint. */
  private fakeFor(group: string, endpoint: string) {
    for (const fakes of this.fakes.toReversed()) {
      // SAFETY: `Fakes` is keyed by group identifiers, each holding fakes by endpoint.
      const byGroup = fakes[group as GroupId<Groups>] as object | undefined;

      const found = Object.entries(byGroup ?? {}).find(
        ([name]) => name === endpoint
      );

      if (found) {
        // SAFETY: the server calls an endpoint's fake with that endpoint's
        // decoded request, which is what `Fakes` typed it for.
        return found[1] as AnyFake;
      }
    }

    return undefined;
  }

  /** The fake for an endpoint, run on its decoded request. */
  run(group: string, endpoint: string, request: DecodedRequest) {
    const fake = this.fakeFor(group, endpoint);

    if (!fake) {
      this.unanswered.push(`${group}.${endpoint}`);

      return Effect.fail(
        apiFailure("INTERNAL_ERROR", `No fake for ${group}.${endpoint}`)
      );
    }

    const answer = fake(request);

    if (Effect.isEffect(answer)) return answer;

    return isFailure(answer) ? Effect.fail(answer) : Effect.succeed(answer);
  }

  /** What the intercepts answer for a request, the first that does. */
  interceptFor(sent: Sent) {
    const intercepts = [...this.intercepts];

    return Effect.gen(function* () {
      for (const intercept of intercepts) {
        const result = intercept(sent);
        const answer = Effect.isEffect(result) ? yield* result : result;

        if (answer !== undefined) return answer;
      }

      return undefined;
    });
  }

  /** The app's `HttpClient`, sending each request to the fake API. */
  get layer() {
    // SAFETY: the client reads only what any FakeApi has; `Groups` types the fakes.
    return Layer.effect(
      HttpClient.HttpClient,
      makeClient(this as FakeApi<HttpApiGroup.Constraint>)
    );
  }
}

/** Every group of an API with its endpoints' names. */
function groupsOf(api: AnyApi) {
  const groups = new Map<string, string[]>();

  // SAFETY: every HttpApi value can be reflected; the types are erased here.
  HttpApi.reflect(api as typeof CoreApi, {
    onGroup: ({ group }) => {
      groups.set(group.identifier, Object.keys(group.endpoints));
    },
    onEndpoint: () => {},
  });

  return groups;
}

/** The part of `HttpApiBuilder.group`'s handlers the fake uses, for endpoints named at runtime. */
type Handlers = {
  handle(
    name: string,
    handler: (request: DecodedRequest) => Effect.Effect<Body, ApiFailure>
  ): Handlers;
};

/** One API's handlers: each endpoint runs the test's fake. */
function groupHandlers(api: FakeApi<HttpApiGroup.Constraint>, served: AnyApi) {
  let merged = Layer.empty;

  for (const [group, endpoints] of groupsOf(served)) {
    // SAFETY: the group was reflected from this API; the types are erased here.
    const layer = HttpApiBuilder.group(served as never, group, (handlers) => {
      // SAFETY: every endpoint of the group gets a handler below, and each
      // fake's request and answer were typed by `Fakes`.
      let built: Handlers = handlers as never;

      for (const endpoint of endpoints) {
        built = built.handle(endpoint, (request) =>
          api.run(group, endpoint, request)
        );
      }

      // SAFETY: as above.
      return built as never;
    });

    // SAFETY: the handlers need only the middlewares `handlersFor` provides.
    merged = Layer.merge(merged, layer as Layer.Layer<never>);
  }

  return merged;
}

/** The APIs' handlers: each endpoint runs the test's fake. */
function handlersFor(api: FakeApi<HttpApiGroup.Constraint>) {
  // The session cookie, as the Worker's `Authenticated` reads it.
  const authenticated = Layer.succeed(Authenticated)(
    Authenticated.of((effect) =>
      api.user === null
        ? Effect.fail(apiFailure("UNAUTHORIZED", "Authentication is required"))
        : readableDecodeErrors(
            Effect.provideService(effect, CurrentUser, {
              user: api.user,
              authKind: "session",
              scopes: [],
              sessionId: "ses_play",
            })
          )
    )
  );

  const middleware = Layer.mergeAll(
    authenticated,
    ReadableInputLive,
    // The Worker's throttle, admin guards and deployment-managed records
    // are the stack tests'; here they let requests through.
    Layer.succeed(AuthThrottle)(AuthThrottle.of((effect) => effect)),
    Layer.succeed(AdminAccess)(
      AdminAccess.of((effect) => readableDecodeErrors(effect))
    ),
    Layer.succeed(RejectDeploymentManaged)(
      RejectDeploymentManaged.of((effect) => effect)
    ),
    api.middleware
  );

  let served = Layer.empty;

  for (const one of api.apis) {
    // SAFETY: one handler Layer per group of the API serves all of it.
    const app = HttpApiBuilder.layer(one as typeof CoreApi).pipe(
      Layer.provide(
        Layer.provide(groupHandlers(api, one), middleware) as Layer.Layer<never>
      )
    ) as Layer.Layer<never>;

    served = Layer.merge(served, app);
  }

  return Layer.provide(served, HttpServer.layerServices);
}

const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
  Match.value(request.body).pipe(
    Match.tag(
      "Uint8Array",
      // SAFETY: the app's JSON bodies are fresh bytes over a plain ArrayBuffer.
      (body) => body.body as Uint8Array<ArrayBuffer>
    ),
    // SAFETY: the app sends text or a Blob as a raw body.
    Match.tag("Raw", (body) => body.body as BodyInit),
    Match.tag("FormData", (body) => body.formData),
    Match.orElse(() => undefined)
  );

const makeClient = (api: FakeApi<HttpApiGroup.Constraint>) =>
  Effect.gen(function* () {
    const serve = yield* HttpRouter.toHttpEffect(handlersFor(api));

    return HttpClient.make((request, url) =>
      Effect.gen(function* () {
        const absolute = new URL(url.pathname + url.search, origin);
        const body = bodyOf(request);

        const sent: Sent = {
          method: request.method,
          path: absolute.pathname,
          search: absolute.search,
          body:
            body instanceof Uint8Array
              ? jsonBody(new TextDecoder().decode(body))
              : Option.none(),
        };

        api.sent.push(sent);

        const intercepted = yield* api.interceptFor(sent);

        if (intercepted === "network") {
          return yield* Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                description: "The fake network dropped the request",
              }),
            })
          );
        }

        if (intercepted) {
          return HttpClientResponse.fromWeb(request, intercepted);
        }

        const web = new Request(absolute, {
          method: request.method,
          headers: request.headers,
          body: body ?? null,
        });

        const response = yield* serve.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(web)
          ),
          Effect.scoped,
          Effect.catchCause(() =>
            Effect.succeed(HttpServerResponse.empty({ status: 500 }))
          )
        );

        return HttpClientResponse.fromWeb(
          request,
          HttpServerResponse.toWeb(response)
        );
      })
    );
  });
