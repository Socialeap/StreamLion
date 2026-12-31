export function fieldFileExtension(type) {
  const [kind, subtype] = type.split(/[;/]/);
  if (subtype === "jpeg") return "jpg";
  if (subtype === "quicktime") return "mov";
  if (kind === "audio" && subtype === "mp4") return "m4a";
  return /^[a-z0-9]{1,12}$/.test(subtype || "") ? subtype : "bin";
}
