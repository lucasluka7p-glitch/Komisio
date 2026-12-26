import { extractDocumentFields, type DocumentExtraction, type DocumentRole, type DocumentType } from "../document-extraction";
import { mrzIdentities } from "../document-mrz";
import { registrationOpticalZones } from "../registration-mrz";

export const SPECIAL_DOCUMENT_TYPES: DocumentType[] = [
  "provisional_registration", "registration_request", "purchase_declaration", "vehicle_record",
];

const TECHNICAL_KEYS = [
  "oldCoHolderCount", "marque", "nomCommercial", "tvv", "categorieCe", "genreNational", "energie",
  "carrosserieCe", "carrosserieNational", "cylindree", "puissanceNette", "ptTechnique", "ptac",
  "ptra", "ptEnService", "ptav", "placesAssises", "placesDebout", "numeroReception",
  "niveauSonore", "vitesseMoteur", "co2",
];

export type ValidatedVision = {
  documentType: DocumentType;
  fields: Record<string, string>;
  providerFields: Record<string, string>;
  checkedFields?: Record<string, number>;
  checkedProviderFields?: Record<string, number>;
  multipleBuyers?: boolean;
};

const letters = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z]/g, "");

/** Additional labelled data returned in the same Gemini request; never persisted as raw text. */
export function supplementGeminiFirst(
  validated: ValidatedVision,
  supplementary: unknown,
  idRole: DocumentRole,
): ValidatedVision {
  if (!Array.isArray(supplementary)) return validated;
  const lines = supplementary.slice(0, 60)
    .filter((line): line is string => typeof line === "string" && line.length > 0 && line.length <= 160 && !/[\r\n]/.test(line))
    .map(line => line.trim());
  if (!lines.length) return validated;
  const result: ValidatedVision = {
    ...validated,
    fields: { ...validated.fields },
    providerFields: { ...validated.providerFields },
    checkedFields: {},
    checkedProviderFields: {},
  };
  const checked = (key: string, value: string, field = true, provider = true) => {
    if (field) {
      result.fields[key] = value;
      result.checkedFields![key] = 99;
    }
    if (provider) {
      result.providerFields[key] = value;
      result.checkedProviderFields![key] = 99;
    }
  };
  const optical = lines.filter(line => /^[A-Z0-9< ]{20,80}$/i.test(line)).join("\n");

  if (result.documentType === "registration") {
    const technical = lines.filter(line =>
      /^(?:C\.4\.1|D\.[123]|J(?:\.[123])?|P\.[123]|F\.[123]|G(?:\.1)?|S\.[12]|K|U\.[12]|V\.7)\s*[:=]\s*\S/.test(line),
    );
    if (technical.length) {
      const parsed = extractDocumentFields("CERTIFICAT D'IMMATRICULATION\n" + technical.join("\n"), "registration", 88);
      for (const key of TECHNICAL_KEYS) {
        const value = parsed.providerFields?.[key];
        if (value && !parsed.providerConflicts?.includes(key)) result.providerFields[key] = value;
      }
    }
    const zones = registrationOpticalZones(optical);
    for (const key of ["registration", "vin", "formulaNumber"] as const) {
      const values = [...new Set(zones.map(zone => zone[key]).filter((value): value is string => !!value))];
      if (values.length === 1) checked(key, values[0]);
    }
  } else if (result.documentType === "identity") {
    const identities = mrzIdentities(optical);
    if (identities.length === 1) {
      const id = identities[0];
      if (idRole === "holder_identity") {
        result.providerFields.lastName = id.lastName;
        result.providerFields.firstName = id.firstName;
        checked("holderIdentity", id.lastName + " " + id.firstName);
        checked("birthDate", id.birthDate, false, true);
        if (id.sex) checked("holderSex", id.sex, false, true);
      } else {
        const buyer = idRole !== "requester_identity";
        const lastKey = buyer ? "buyerLastName" : "lastName";
        const firstKey = buyer ? "buyerFirstName" : "firstName";
        const birthKey = buyer ? "buyerBirthDate" : "birthDate";
        checked(lastKey, id.lastName);
        const printed = result.fields[firstKey];
        const longer = !!printed && letters(printed).startsWith(letters(id.firstName)) &&
          (letters(id.firstName).length >= 12 || printed.toUpperCase().startsWith(id.firstName.toUpperCase() + " "));
        if (!longer) checked(firstKey, id.firstName);
        checked(birthKey, id.birthDate);
        if (buyer) {
          result.providerFields.buyerPersonType = "PHYSIQUE";
          if (id.sex) checked("buyerSex", id.sex, false, true);
        }
      }
    }
  }
  return result;
}

export type GeminiFirstFallbackReason =
  | "error" | "timeout" | "skipped_cap" | "empty_result" | "missing_critical_fields"
  | "special_document" | "multiple_documents" | "conflicts";

/** Core fields only: optional details and the absent formula of an FNI card must not force local OCR. */
export function geminiFirstFallbackReason(
  extraction: DocumentExtraction,
  idRole: DocumentRole,
): GeminiFirstFallbackReason | null {
  const f = extraction.fields || {};
  const p = extraction.providerFields || {};
  const has = (...values: (string | undefined)[]) => values.some(value => typeof value === "string" && value.trim().length > 0);
  if (!Object.keys(f).length && !Object.keys(p).length) return "empty_result";
  if (SPECIAL_DOCUMENT_TYPES.includes(extraction.documentType)) return "special_document";

  switch (extraction.documentType) {
    case "registration":
      if (f.registration?.startsWith("WW-")) return "special_document";
      if (!has(f.registration, f.vin) && !has(f.holderIdentity)) return "empty_result";
      if (!has(f.registration) || !has(f.vin) || !has(f.holderIdentity)) return "missing_critical_fields";
      break;
    case "identity":
      if (idRole === "holder_identity") {
        // The reverse side of an identity document may contain only the address.
        if (has(f.holderAddress) && !has(f.holderIdentity) && !has(p.lastName, p.firstName)) break;
        if (!has(f.holderIdentity) || !has(p.birthDate, f.birthDate)) return "missing_critical_fields";
      } else if (idRole === "requester_identity") {
        if (!has(f.lastName) || !has(f.firstName) || !has(f.birthDate)) return "missing_critical_fields";
      } else {
        if (has(f.deliveryAddress) && !has(f.buyerLastName, f.buyerFirstName, f.lastName, f.firstName)) break;
        if (!has(f.buyerLastName, f.lastName) || !has(f.buyerFirstName, f.firstName) || !has(f.buyerBirthDate, f.birthDate))
          return "missing_critical_fields";
      }
      break;
    case "sale":
      if (!has(f.registration, f.vin) ||
          !has(p.saleBuyerFullName, f.buyerLastName) ||
          !has(p.holderIdentity, f.holderIdentity)) return "missing_critical_fields";
      break;
    case "address":
      if (!has(f.deliveryAddress, f.holderAddress)) return "empty_result";
      break;
    default:
      return "empty_result";
  }
  const conflicts = [...(extraction.conflicts || []), ...(extraction.providerConflicts || [])]
    .filter(key => key !== "saleBuyerFullName");
  return conflicts.length ? "conflicts" : null;
}
