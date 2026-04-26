namespace UUrl {
  export const withoutOrigin = (
    url: // Support Location
    Pick<URL, "href" | "origin">,
  ) => url.href.slice(url.origin.length);
}

export default UUrl;
