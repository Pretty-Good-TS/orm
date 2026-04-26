import { z } from "zod";

import UBoolean from "./UBoolean.mts";

type FullName = {
  first: string;
  middle?: string;
  last: string;
};
namespace FullName {
  export const zodSchema = () =>
    z.object({ first: z.string(), last: z.string() });
  export const format = (name: FullName | undefined | null) =>
    !name
      ? ""
      : [name.first, name.middle, name.last]
          .filter(UBoolean.isTruthy)
          .join(" ");
}

export default FullName;
