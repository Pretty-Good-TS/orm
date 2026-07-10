import Model from "../Model.js";
import Association from "../model/Association.js";
import Bookable from "./Bookable.js";

export default class StaffProfile extends Model.define(
  "StaffProfile",
  "staff_profiles",
  {}
).base() {}
// The asJson serializer lives in ./serializers/staffProfile.ts — a class
// member naming its own class in its initializer is a TS7022 cycle.
