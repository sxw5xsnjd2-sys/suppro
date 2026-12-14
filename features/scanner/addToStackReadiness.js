// What Add to Stack should do for a product on the scan result screen.
//
// Add to Stack for a catalogue product needs ingredients linked to SUPPRO's
// supplement catalogue (product_active_ingredients). A product can show its
// listing's ingredients without having any linked yet (for example one saved
// before linking existed, or whose ingredient names aren't in the catalogue).
// Rather than open a form that can only fail, offer to add the label with
// photos when that's possible, or explain how to add it otherwise.

export const ADD_TO_STACK_ACTIONS = Object.freeze({
  ADD: "add",
  OFFER_PHOTOS: "offer_photos",
  EXPLAIN: "explain",
});

export const ADD_LABEL_FIRST_TITLE = "Add the label first";
export const ADD_LABEL_FIRST_MESSAGE =
  "We couldn't confirm this product's ingredients and doses from its listing yet. Take photos of the label to add it to your stack.";
export const SCAN_LABEL_TO_ADD_MESSAGE =
  "We couldn't confirm this product's ingredients and doses yet. Scan its barcode and add photos of the label to add it to your stack.";

// hasLinkedIngredientRows is false only when the product detail loaded and
// had no linked rows; unknown (undefined) keeps the existing behaviour.
export function getAddToStackAction({
  isSupplementProduct,
  hasLinkedIngredientRows,
  canImproveWithPhotos,
}) {
  if (!isSupplementProduct || hasLinkedIngredientRows !== false) {
    return ADD_TO_STACK_ACTIONS.ADD;
  }
  return canImproveWithPhotos
    ? ADD_TO_STACK_ACTIONS.OFFER_PHOTOS
    : ADD_TO_STACK_ACTIONS.EXPLAIN;
}
