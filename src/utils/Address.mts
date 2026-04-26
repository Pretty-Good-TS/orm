import Chainable from "./Chainable.mts";

type Address = {
  // Number + street
  addressLine1: string;
  // Apt, Ste, etc...
  addressLine2?: string;
  // City/town
  locality: string;
  // State/province
  subdivision: string;
  // Zip code
  postalCode: string;
  country: string;
};

namespace Address {
  export type Us = {
    addressLine1: string;
    addressLine2?: string;
    city: string;
    state: string;
    zip: string;
    country: "US";
  };
  export const normalize = ((address: Address & Us): Address => ({
    addressLine1: address.addressLine1,
    addressLine2: address.addressLine2,
    locality: address.locality || address.city,
    subdivision: address.subdivision || address.state,
    postalCode: address.postalCode || address.zip,
    country: address.country || "US",
  })) as (address: Address | Us) => Address;

  export const format = Chainable.create(
    Chainable.wrapFactory(
      ({ omit = [] as Extract<keyof Address, "addressLine2">[] }) =>
        (address: Address | undefined) =>
          !address
            ? ""
            : `${address.addressLine1}${
                !omit.includes("addressLine2") && address.addressLine2
                  ? `, ${address.addressLine2}`
                  : ""
              }, ${address.locality} ${address.subdivision} ${address.postalCode}`,
    ),
    {
      omit: () => (fields: Extract<keyof Address, "addressLine2">[]) => ({
        omit: fields,
      }),
    },
  );
}

export default Address;
