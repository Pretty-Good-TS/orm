namespace UHeaders {
  export const toObject = (headers: Headers) =>
    Object.fromEntries([...headers.entries()]);

  export namespace Init {
    export function toObject(headers: HeadersInit | undefined) {
      if (!headers) return {};
      if (headers instanceof Headers) return UHeaders.toObject(headers);
      if (Array.isArray(headers)) return Object.fromEntries(headers);
      return headers;
    }
  }
}

export default UHeaders;
