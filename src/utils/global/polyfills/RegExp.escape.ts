// RegExp.escape (ES2025). TypeScript's lib.es2025 declares it; engines that
// haven't shipped it yet get a functional fallback: escape every regex
// syntax character, plus a leading alphanumeric (as \x hex) so the result
// can never fuse with a preceding token.
export {};

if (typeof RegExp.escape !== "function") {
  RegExp.escape = (string: string): string =>
    string.replace(
      /^[0-9A-Za-z]|[\\^$.*+?()[\]{}|/-]/g,
      (char, offset: number) =>
        offset === 0 && /[0-9A-Za-z]/.test(char)
          ? `\\x${char.codePointAt(0)!.toString(16).padStart(2, "0")}`
          : `\\${char}`,
    );
}
