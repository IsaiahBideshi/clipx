const SORTS = {
  newest: { column: "created_at_ms", field: "createdAt", descending: true },
  oldest: { column: "created_at_ms", field: "createdAt", descending: false },
  largest: { column: "size", field: "size", descending: true },
  smallest: { column: "size", field: "size", descending: false },
  nameAsc: { column: "name", field: "name", descending: false },
  nameDesc: { column: "name", field: "name", descending: true },
};

export const UPLOAD_ID_QUERY = "SELECT clip_id FROM clip_uploads WHERE path IN (?, ?) ORDER BY rowid DESC LIMIT 1";

export function foldCase(text) {
  return String(text).toLowerCase();
}

function getSort(sort) {
  return SORTS[sort] || SORTS.newest;
}

export function getTagKey(tag) {
  return tag?.id ?? tag;
}

export function getSavedGameName(metadata) {
  const name = metadata?.game?.label || metadata?.game?.name;
  return name ? String(name).replace(/ \(\d{4}\)$/, "") : null;
}

export function buildClipFilter({ name, game, uploaded, tags } = {}) {
  const clauses = [];
  const params = [];

  if (name) {
    clauses.push("AND instr(fold_case(clips.name), ?) > 0");
    params.push(foldCase(name));
  }
  if (game) {
    clauses.push("AND clips.game_name = ?");
    params.push(String(game));
  }
  if (uploaded != null) {
    clauses.push(`AND ${uploaded ? "" : "NOT "}EXISTS (
      SELECT 1
      FROM clip_uploads
      WHERE clip_uploads.path IN (clips.path, json_extract(clips.saved_metadata_json, '$.originalPath'))
    )`);
  }
  if (tags?.length) {
    clauses.push(`AND EXISTS (
      SELECT 1
      FROM json_each(clips.saved_metadata_json, '$.tags') tag
      WHERE CASE tag.type WHEN 'object' THEN json_extract(tag.value, '$.id') ELSE tag.value END
        IN (${tags.map(() => "?").join(", ")})
    )`);
    params.push(...tags.map((tag) => String(getTagKey(tag))));
  }

  return { where: clauses.join("\n"), params };
}

export function buildClipOrder(sort, cursor) {
  const { column, descending } = getSort(sort);
  const value = column === "name" ? "fold_case(clips.name)" : `clips.${column}`;
  const direction = descending ? "DESC" : "ASC";
  const after = descending ? "<" : ">";
  const hasCursor = cursor?.value != null && Boolean(cursor.path);

  return {
    orderBy: `${value} ${direction}, clips.path ${direction}`,
    where: hasCursor ? `AND (${value} ${after} ? OR (${value} = ? AND clips.path ${after} ?))` : "",
    params: hasCursor ? [cursor.value, cursor.value, cursor.path] : [],
  };
}

export function getClipCursor(sort, row) {
  if (!row) {
    return null;
  }

  const { column } = getSort(sort);
  return { value: column === "name" ? foldCase(row.name) : row[column], path: row.path };
}

export function matchesClipFilter(clip, { name, game, uploaded, tags } = {}) {
  return (
    (!name || foldCase(clip.name).includes(foldCase(name))) &&
    (!game || clip.gameName === game) &&
    (uploaded == null || Boolean(clip.uploadId) === uploaded) &&
    (!tags?.length || (clip.savedMetadata?.tags || []).some((tag) => tags.some((wanted) => getTagKey(wanted) === getTagKey(tag))))
  );
}

function compareValues(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareClips(sort, a, b) {
  const { field, descending } = getSort(sort);
  const valueOf = (clip) => (field === "name" ? foldCase(clip.name) : Number(clip[field] || 0));
  const order = compareValues(valueOf(a), valueOf(b)) || compareValues(a.path, b.path);
  return descending ? -order : order;
}
