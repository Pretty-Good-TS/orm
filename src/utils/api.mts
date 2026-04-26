import { Options } from "ky";

import Http from "./Http.mts";
import Log from "./Log.mts";
import UFunction from "./UFunction.mts";
import UObject from "./UObject.mts";
import UPromise from "./UPromise.mts";
import UType from "./UType.mts";
import UHeaders from "./UHeaders.mts";
import UBoolean from "./UBoolean.mts";
import UArray from "./UArray.mts";

declare const response: unique symbol;
createRestApi.response = Symbol("response") as typeof response;
declare const timestamp: unique symbol;
createRestApi.timestamp = Symbol("timestamp") as typeof timestamp;

type Method<Req, Res> = (req: Req, options?: RequestInit) => Promise<Res>;
const methods = ["GET", "POST", "PUT", "DELETE", "PATCH"] as const;
namespace Method {
  export type Name = (typeof methods)[number];
}

export type ResponseContext = {
  [createRestApi.response]: Response;
  [createRestApi.timestamp]: number;
};
export type Get<Req, Res> = {
  GET: Method<Req, Res & ResponseContext>;
};
export type Delete<Req = {}, Res = {}> = {
  DELETE: Method<Req, Res & ResponseContext>;
};
export type Put<Req, Res = {}> = { PUT: Method<Req, Res & ResponseContext> };
export type Post<Req, Res = {}> = { POST: Method<Req, Res & ResponseContext> };
export type Patch<Req, Res = {}> = {
  PATCH: Method<Req, Res & ResponseContext>;
};

namespace RestApi {
  export type RequestFrom<
    MethodName extends Method.Name,
    T extends {
      [Key in MethodName]: Method<any, any>;
    },
  > = Parameters<T[MethodName]>[0];
  export type ResponseFrom<
    MethodName extends Method.Name,
    T extends {
      [Key in MethodName]: Method<any, any>;
    },
  > = Awaited<ReturnType<T[MethodName]>>;
}
export default RestApi;

export type Exchange<Request, Response> = {
  request: Request;
  response: Response;
};

type AnyMethod = Partial<
  Get<any, any> &
    Delete<any, any> &
    Put<any, any> &
    Post<any, any> &
    Patch<any, any>
>;

export type ApiSchema =
  | AnyMethod
  | {
      [key: string]: ApiSchema;
    };

// TODO: Switch to use RestApi from other codebase
export function createRestApi<Api extends ApiSchema>(
  baseUrl: string,
  fetch: (
    input: string,
    init: RequestInit,
  ) => Promise<Response> = globalThis.fetch,
  clientOptions: {
    resolveTimestamp?: (response: Response) => number | undefined;
  } = {},
): Api {
  return new Proxy(
    {},
    {
      get(_, property: any) {
        if (!methods.includes(property))
          return createRestApi(`${baseUrl}/${property}`, fetch, clientOptions);

        return (body: any, options: RequestInit & { stub?: any } = {}) => {
          if (contextStack.length > 0) {
            options.headers = {
              ...Object.assign(
                {},
                ...contextStack.map((c) => c.headers).filter(UBoolean.isTruthy),
              ),
              ...UHeaders.Init.toObject(options.headers),
            };
          }

          const resolvedBody = UObject.transform.deep(
            body,
            ([key, value], next) => {
              if (value === undefined) return;
              return [
                key.replace(/[A-Z]/g, (s) => `_${s.toLowerCase()}`),
                value instanceof Date ? value.toISOString() : next(),
              ];
            },
          );
          const res = options.stub
            ? Promise.resolve(options.stub)
            : fetch(
                property !== "GET" && property !== "DELETE"
                  ? baseUrl
                  : `${baseUrl}?${new URLSearchParams(
                      resolvedBody || {},
                    ).toString()}`,
                {
                  method: property,
                  ...(property !== "GET" && {
                    body: JSON.stringify(resolvedBody),
                  }),
                  ...options,
                  headers: {
                    "Content-Type": "application/json",
                    ...UHeaders.Init.toObject(options.headers),
                  },
                },
              ).then(async (response) => {
                if (response.status >= 400)
                  throw await response
                    .json()
                    .catch((e) => {
                      console.error(e);
                      return {};
                    })
                    .then((res) =>
                      Object.assign(
                        new Error(
                          res?.message ||
                            Http.StatusCode.format(response.status) ||
                            `Request failed with a ${response.status} status code.`,
                        ),
                        { response },
                      ),
                    );
                return Object.assign(
                  UObject.transform.deep(
                    await response.json(),
                    ([key, value], next) => [
                      key.replace(/_[a-z0-9]/g, (s) => s[1]!.toUpperCase()),
                      key.endsWith("_at") ? value && new Date(value) : next(),
                    ],
                  ),
                  {
                    [createRestApi.response]: response,
                    [createRestApi.timestamp]:
                      clientOptions.resolveTimestamp?.(response),
                  },
                );
              });

          Log.withTrace(
            `${options.stub ? "STUB " : ""}%c[Rest] %c${property} %c${baseUrl}`,
            "color: green",
            "color: #af0",
            "color: #0af",
            resolvedBody,
            " -> ",
            res,
          );

          return res;
        };
      },
    },
  ) as Api;
}

createRestApi.stubs = <Api extends ApiSchema>(
  api: Api,
  stubs: Stubs<Api> | undefined,
  stubOptions: {
    hooks?: {
      beforeRequest?: (context: {
        req: any;
        options: RequestInit;
      }) => UPromise.Maybe<any>;
      afterResponse?: (context: {
        req: any;
        options: RequestInit;
        res: any;
      }) => UPromise.Maybe<any>;
    };
  } = {},
) => {
  if (!stubs && !stubOptions.hooks) return api;

  return new Proxy(
    {},
    {
      get(_, property: any): any {
        if (!methods.includes(property))
          return createRestApi.stubs(
            // @ts-expect-error
            api[property],
            // @ts-expect-error
            stubs?.[property] ||
              // @ts-expect-error
              (stubs?.[
                Object.keys(stubs).find((key) => /^\w+_\[\w+\]$/.test(key))!
              ] as any),
            stubOptions,
          );

        return async (req: any, requestOptions: RequestInit = {}) => {
          const beforeRequest = stubOptions.hooks?.beforeRequest?.({
            req,
            options: requestOptions,
          });
          if (beforeRequest instanceof Response)
            return UPromise.delay(200).then(() => beforeRequest.json());
          if (beforeRequest) req = beforeRequest;

          // @ts-expect-error
          const stub = stubs?.[property];

          const res = await (stub
            ? Promise.resolve(
                stub({
                  req,
                  options: requestOptions,
                  makeRequest: (_req = req, _options = requestOptions) =>
                    // @ts-expect-error
                    api[property](_req, _options),
                }),
              ).then(() => UPromise.delay(200))
            : // @ts-expect-error
              api[property](req, requestOptions));

          const afterResponse = stubOptions.hooks?.afterResponse?.({
            req,
            options: requestOptions,
            res,
          });
          if (afterResponse)
            return {
              ...afterResponse,
              [createRestApi.timestamp]: res[createRestApi.timestamp],
              [createRestApi.response]: res[createRestApi.response],
            };
          return res;
        };
      },
    },
  ) as Api;
};

type Stubs<Api extends ApiSchema> = {
  [Key in keyof Api]?: Api[Key] extends (
    req: infer Req,
    options?: Options,
  ) => Promise<infer Res>
    ? (context: {
        // params: Record<string, string>;
        req: Req;
        options?: Options;
        makeRequest: UFunction.OptionalArgs<Api[Key]>;
      }) => UPromise.Maybe<Res>
    : Stubs<UType.Narrow<Api[Key], ApiSchema>>;
};

type Context = {
  headers?: Record<string, string>;
};

const contextStack: [Context, ...Context[]] = [{ headers: {} }];
createRestApi.provideContext = (context: Context, fn?: () => void) => {
  if (!fn) {
    Object.assign(contextStack[0].headers, context.headers);
  } else {
    contextStack.push(context);
    try {
      return fn();
    } finally {
      contextStack.pop();
    }
  }
};
