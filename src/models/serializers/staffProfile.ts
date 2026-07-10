import Model from "../../Model.js";
import StaffProfile from "../StaffProfile.js";

// Serializers live BESIDE their class, not on it: a class-member
// initializer that names its own class (`Model.Preload.spec(StaffProfile,
// ...)` inside StaffProfile's body) is a TS7022 inference cycle.
export const asJson = Model.Preload.fn(
  Model.Preload.spec(StaffProfile, {}),
  () => ({}),
);
