type Base64 = string & {};

namespace Base64 {
  export namespace UrlSafe {
    export const encode = (string: string): Base64 =>
      btoa(string).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    export const decode = (base64: Base64): string =>
      atob(base64.replace(/-/g, "+").replace(/_/g, "/"));
  }
}

export default Base64;
