export const VISIT_ADDRESS_FIELDS = [
  "address",
  "address2",
  "city",
  "region",
  "postal",
  "country",
];

export function visitAddress(project) {
  return VISIT_ADDRESS_FIELDS.map((key) => project[key]?.trim())
    .filter(Boolean)
    .join(", ");
}

export function completeVisitAddress(project) {
  return (
    /^(?:[A-Z]?\d[\w-/]*)\s+\S/i.test(project.address?.trim()) &&
    Boolean(
      project.city?.trim() && project.region?.trim() && project.postal?.trim(),
    )
  );
}

const streetSuffixes = {
  avenue: "ave",
  boulevard: "blvd",
  court: "ct",
  drive: "dr",
  lane: "ln",
  place: "pl",
  road: "rd",
  street: "st",
};

function streetKey(text) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[.,]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(
      /\b(avenue|boulevard|court|drive|lane|place|road|street)$/,
      (suffix) => streetSuffixes[suffix],
    );
}

function postalsMatch(left, right) {
  const normalize = (value) => value.toUpperCase().replace(/[\s-]/g, "");
  const booked = normalize(left);
  const map = normalize(right);
  if (booked === map) return true;
  // Maps may omit the ZIP+4 from a US address.
  if (!/^\d{5}(?:\d{4})?$/.test(booked) || !/^\d{5}(?:\d{4})?$/.test(map))
    return false;
  return (
    Math.min(booked.length, map.length) === 5 &&
    booked.slice(0, 5) === map.slice(0, 5)
  );
}

export function visitAddressError(project, check) {
  if (!completeVisitAddress(project))
    return "Add the street number, city, state or region, and postal code.";
  if (
    !check ||
    typeof check.street !== "string" ||
    typeof check.postal !== "string" ||
    check.street.length > 1000 ||
    check.postal.length > 1000 ||
    streetKey(check.street) !== streetKey(project.address) ||
    !postalsMatch(project.postal, check.postal)
  )
    return "The Maps street address or postal code differs from the booking. Check with the client or site contact.";
  if (
    check.placeId &&
    (typeof check.placeId !== "string" || !/^[\w-]{1,500}$/.test(check.placeId))
  )
    return "Enter a valid Google Maps place ID or leave it blank.";
  return "";
}

export function visitMapsURL(address, placeId, preview = false) {
  const url = new URL(
    "https://www.google.com/maps/" + (preview ? "search/" : "dir/"),
  );
  url.searchParams.set("api", "1");
  url.searchParams.set(preview ? "query" : "destination", address);
  if (placeId)
    url.searchParams.set(
      preview ? "query_place_id" : "destination_place_id",
      placeId,
    );
  return url.href;
}
