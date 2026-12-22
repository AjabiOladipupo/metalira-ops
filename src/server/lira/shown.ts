/**
 * What a card's `prepare` step read about a value the model gave, for the row that shows it
 * (slice 12.6, review L1): "Operations and 2 departments under it", not just "Operations". Its
 * keys are the card's `fields`. Taken off before the input is checked, stored or hashed; the model
 * can't send it, as it is in no card's `fields`.
 */
export const SHOWN_KEY = "liraShown";
