#!/usr/bin/env -S deno run -A --quiet
import Transform from "@repo/icons/transform";

const [mode, directPath] = Deno.args;
if (!(Transform.Mode.list as readonly string[]).includes(mode)) {
  console.error(`Usage: icons <${Transform.Mode.list.join("|")}> [file-path]`);
  Deno.exit(1);
}
try {
  const filePath = directPath ?? (await Transform.hookFilePath());
  if (filePath) await Transform.file(filePath, mode as Transform.Mode);
} catch (err) {
  console.error(`icons hook (${mode}): ${err}`);
}
