import { z } from "zod";

type Email = `${string}@${string}`;

namespace Email {
  export const zodSchema = z.string().email() as z.ZodType<Email>;
  export const isValid = (email: string | undefined): email is Email =>
    zodSchema.safeParse(email).success;
}

export default Email;
