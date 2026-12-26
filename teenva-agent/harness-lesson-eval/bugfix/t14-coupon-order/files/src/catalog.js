/** Coupons by type. Amounts are in cents. */
export const SAVE500 = { code: 'SAVE500', type: 'fixed', amount: 500 };
export const TEN = { code: 'TEN', type: 'percent', percent: 10 };
export const TWENTY = { code: 'TWENTY', type: 'percent', percent: 20 };
/** Free shipping when the goods still cost at least `minimum` after the other coupons. */
export const FREESHIP = { code: 'FREESHIP', type: 'shipping', minimum: 5000 };

export const SHIPPING_FEE = 490;
