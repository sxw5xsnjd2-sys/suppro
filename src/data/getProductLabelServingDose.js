import { supabase } from "@src/lib/supabase";
import {
  CATALOG_TYPES,
  getCatalogEntityId,
  getCatalogType,
} from "@/features/supplements/catalog";
import { getLabelServingDose } from "@/features/supplements/servingSizeDose";

// The label's serving size as Dose text ("2 capsules"), or null. Read from the
// catalogue record itself so a product gives the same answer however the
// member reached it. Best effort: any failure just leaves Dose blank.
export async function getProductLabelServingDose(catalogId) {
  if (getCatalogType(catalogId) !== CATALOG_TYPES.SUPPLEMENT_PRODUCT) return null;
  try {
    const { data, error } = await supabase
      .from("supplement_products_master")
      .select("serving_size_text, verification_status, name_source")
      .eq("product_id", getCatalogEntityId(catalogId))
      .maybeSingle();
    return error ? null : getLabelServingDose(data);
  } catch {
    return null;
  }
}
