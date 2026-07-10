import Bookable from "../Bookable.ts";
import Organization from "../Organization.ts";

const orgId = "";

(
  await Organization.includes({
    bookables: Bookable.Serializer.asJson.preloadSpec,
  }).findBy({ publicId: orgId })
)?.bookables.map(Bookable.Serializer.asJson);
