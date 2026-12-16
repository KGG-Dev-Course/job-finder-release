// URL / job-key helpers shared by the site files (lib/sites/<id>.js).

export const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** `re`'s first non-empty group of `url`, lower case, as "<prefix>/<group>"; "" when it doesn't match. */
export const keyBy = (prefix, re) => (url) => {
  const m = String(url || "").match(re);
  const id = m && m.slice(1).find(Boolean);
  return id ? `${prefix}/${id.toLowerCase()}` : "";
};
