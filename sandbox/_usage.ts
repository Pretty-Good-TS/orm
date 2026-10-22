// Type-level usage playground. Lives outside Model.ts so the library module
// never imports a model — importing a model from Model.ts creates a runtime
// Model -> models -> Model import cycle that hits the temporal dead zone as
// soon as anything actually executes.
import User from "./models/User.js";

// Terminals are lazy: an unconsumed one runs nothing, so even a type
// playground marks what it drops.
void User.test()
  .test2("a")
  .scope1()
  .scope1()
  .first()
  .then((user) =>
    user?.include({
      customerProfiles: {
        user: {},
        organization: {},
        bookings: { bookable: { bookings: { bookable: { bookings: {} } } } },
      },
      paymentMethods: {},
    })
  );
User.test().test().scope1();
void User.scope1().scope1().first();
