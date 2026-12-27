# Rent-to-own projection assumptions

The rent-to-own figure in artzy is an optional planning projection. It is not a rental agreement, financing offer, purchase order, payment schedule, or promise that a gallery will apply the stated credit.

## Required catalogue values

A projection is available only when the gallery-supplied record confirms all of the following:

- `rentEligible: true`;
- a monthly rental amount (`rental.monthlyCAD`);
- the outright purchase amount (`priceCAD`); and
- a rent-to-own purchase credit (`rental.purchaseCreditCAD`).

Missing or invalid values produce an incomplete projection; artzy does not infer a credit or assume a zero value.

## Calculation assumption

For each rental artwork, the projection is:

`(monthly rental amount × 3) + max(0, purchase price − min(purchase price, purchase credit))`

The application assumes `purchaseCreditCAD` is the total credit applied once against the purchase price after the three-month rental period. The credit is capped at the purchase price and is not deducted from rental payments. Multiple rental artworks are calculated independently and then summed.

The projection is shown separately from the selected acquisition subtotal. It does not include framing, delivery, taxes, later rental periods, financing charges, deposits, insurance, or any provider-specific fees unless those are separately represented by a valid current quote. Those terms must be confirmed with the gallery before a customer commits.

## Provider responsibility

The catalogue provider must supply the actual commercial terms and keep them current. If a gallery uses a different credit schedule (for example, a percentage of rent, a prorated credit, or a credit capped by an agreement), the provider must express that rule explicitly or artzy must be extended with a versioned pricing contract before presenting a calculated projection.
