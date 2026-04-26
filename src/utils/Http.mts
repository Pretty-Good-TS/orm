namespace Http {
  export namespace StatusCode {
    export const format = (() => {
      const messages: Record<number, string> = {
        401: "Unauthorized",
        403: "Forbidden",
        404: "Not Found",
        500: "Internal Server Error",
      };
      return (code: number) => messages[code];
    })();
  }
}

export default Http;
