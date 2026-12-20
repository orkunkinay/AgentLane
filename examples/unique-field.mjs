// Application recipe. Callers must explicitly grant every requested role.
export function uniqueFieldRecipe({ prefix, roles, forbiddenDelimiter }) {
  if (
    typeof prefix !== 'string' ||
    !prefix.length ||
    prefix.length > 120 ||
    prefix !== prefix.trim().replace(/\s+/gu, ' ') ||
    /[\p{Cc}\p{Cf}]/u.test(prefix) ||
    !Array.isArray(roles) ||
    !roles.length ||
    roles.length > 6 ||
    new Set(roles).size !== roles.length ||
    roles.some(
      (role) => !['text', 'cell', 'heading', 'status', 'listitem', 'link'].includes(role),
    ) ||
    typeof forbiddenDelimiter !== 'string' ||
    forbiddenDelimiter.length !== 1 ||
    /[\p{Cc}\p{Cf}\s]/u.test(forbiddenDelimiter)
  )
    throw Error('INVALID_RECIPE');
  const fields = Object.freeze(
    roles.map((role, index) =>
      Object.freeze({ name: 'value' + index, role, type: 'string', prefix, required: false }),
    ),
  );
  return Object.freeze({
    fields,
    select(output) {
      if (
        !output ||
        typeof output !== 'object' ||
        Array.isArray(output) ||
        Object.keys(output).length !== fields.length ||
        fields.some((field) => !Object.hasOwn(output, field.name))
      )
        throw Error('INVALID_COLLECTION_RESULT');
      const values = fields.map((field) => output[field.name]);
      if (
        values.some((value) => value !== null && (typeof value !== 'string' || value.length > 160))
      )
        throw Error('INVALID_COLLECTION_RESULT');
      const present = values.filter((value) => value !== null);
      return present.length === 1 && present[0].trim() && !present[0].includes(forbiddenDelimiter)
        ? present[0]
        : null;
    },
  });
}
export async function collectUniqueField(session, config) {
  const recipe = uniqueFieldRecipe(config);
  try {
    return recipe.select(await session.collect(recipe.fields));
  } catch (error) {
    if ((error.code ?? error.details?.code) === 'FIELD_NOT_READY') return null;
    throw error;
  }
}
