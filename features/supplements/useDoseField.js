import { useEffect, useRef, useState } from "react";
import { getProductLabelServingDose } from "@src/data/getProductLabelServingDose";

export const LABEL_DOSE_HELPER_TEXT =
  "Based on the label’s serving size. Adjust if needed.";

// The Dose field of the supplement form. A new entry starts from the chosen
// product's label serving size. Anything the member types (or clears) is
// theirs from then on, and an existing entry is never prefilled.
export function useDoseField({ savedDose, catalogId, isEdit }) {
  const [dose, setDoseText] = useState(savedDose ?? "");
  const [isFromLabel, setIsFromLabel] = useState(false);
  const editedByMemberRef = useRef(false);

  useEffect(() => {
    if (isEdit || editedByMemberRef.current) return undefined;
    // Another product was chosen: the last one's serving size goes.
    setDoseText("");
    setIsFromLabel(false);
    if (!catalogId) return undefined;

    let current = true;
    getProductLabelServingDose(catalogId).then((labelDose) => {
      if (!current || !labelDose || editedByMemberRef.current) return;
      setDoseText(labelDose);
      setIsFromLabel(true);
    });
    return () => {
      current = false;
    };
  }, [catalogId, isEdit]);

  const changeDose = (text) => {
    if (text === dose) return;
    editedByMemberRef.current = true;
    setDoseText(text);
    setIsFromLabel(false);
  };

  return {
    dose,
    changeDose,
    doseHelperText: isFromLabel ? LABEL_DOSE_HELPER_TEXT : undefined,
  };
}
